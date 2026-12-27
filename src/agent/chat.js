// Planner brain over the OpenAI-compatible Chat Completions API with tool calling (oMLX,
// Ollama, LM Studio, vLLM, llama.cpp, hosted open-model gateways, relays), or an Anthropic Messages
// relay through src/relay/transport.js, with failover to the provider's fallbacks. Streams text, and hands each
// tool call to `onToolCall` the moment its arguments are complete, so the loop can execute it
// while the model is still writing the next one. A call is complete when its arguments parse
// as a JSON object, when the next call index starts, or when the stream ends.

import { resolveApiKey } from "../config.js";
import { postChat } from "../relay/transport.js";
import { fallbacksOf, switchesOn, unanswered } from "../relay/chain.js";
import { quotaGone } from "./failure.js";
import { addUsage, emptyUsage, isThought, netCause, readUsage, retryDelay, sseData, stripThought, ToolCallAccumulator } from "./chat-stream.js";
import { readNonStreamJson } from "./chat-nonstream.js";
export { addUsage, emptyUsage, isThought, netCause, readUsage, retryDelay, repairArgs, sseData, stripThought, ToolCallAccumulator } from "./chat-stream.js";

// A provider that failed is skipped for this long while it has fallbacks, so each turn does not wait on it again.
const COOL_MS = 60000;

// First-token latency of recent turns, per (base URL, model). The intent gate reads this so it
// does not spend its whole budget querying a model that just took longer than the budget to
// produce its first token; the planner itself still uses that provider. Kept in memory only.
const RECENT_TTL_MS = 5 * 60_000;
const recentFirstTokens = new Map(); // key -> { ms, at }
const modelKey = (cfg) => `${String(cfg?.baseUrl ?? "").replace(/\/+$/, "")}|${String(cfg?.model ?? "")}`;
export function noteFirstTokenMs(cfg, ms) {
  if (!cfg || !Number.isFinite(ms) || ms < 0) return;
  recentFirstTokens.set(modelKey(cfg), { ms, at: Date.now() });
  if (recentFirstTokens.size > 32) recentFirstTokens.delete(recentFirstTokens.keys().next().value);
}
export function recentFirstTokenMs(cfg, now = Date.now()) {
  const hit = recentFirstTokens.get(modelKey(cfg));
  return hit && now - hit.at <= RECENT_TTL_MS ? hit.ms : null;
}
export function clearRecentFirstTokens() { recentFirstTokens.clear(); }

export class ChatBrain {
  constructor(cfg) {
    this.name = cfg.name;
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, "");
    this.model = cfg.model;
    this.convention = cfg.convention; // how the model writes screen coordinates (grounding.js CONVENTIONS)
    this.apiKey = resolveApiKey(cfg);
    this.extraBody = cfg.agentExtraBody ?? cfg.extraBody ?? {};
    this.toolChoice = cfg.agentToolChoice ?? cfg.toolChoice;
    this.maxTokens = cfg.agentMaxTokens ?? 1024;
    this.timeoutMs = cfg.timeoutMs ?? 60000;
    this.cfg = cfg;
    this.fallbacks = fallbacksOf(cfg);
    this.cool = new Map(); // provider name -> time it may be tried again
    // Ask for the usage chunk at the end of each stream (stream_options.include_usage); a server
    // that refuses the field gets the request again without it, and is not asked again.
    this.streamUsage = cfg.streamUsage !== false;
    this.stream = cfg.stream ?? true; // false: ask for whole JSON answers (relays that break on SSE)
    this.usage = emptyUsage(); // summed over every turn of this brain (one brain per run)
  }

  // The providers to try, in order: this one, then its fallbacks; one that failed lately goes last.
  candidates() {
    const all = [this.cfg, ...this.fallbacks];
    const now = Date.now();
    return [...all.filter((c) => !(this.cool.get(c.name) > now)), ...all.filter((c) => this.cool.get(c.name) > now)];
  }

  // The request body for candidate c: this brain's own settings for itself, c's model and extras for a fallback.
  bodyFor(c, base) {
    if (c === this.cfg) return { model: this.model, ...base, max_tokens: this.maxTokens, ...this.extraBody };
    return { model: c.model, ...base, max_tokens: this.maxTokens, ...(c.agentExtraBody ?? c.extraBody ?? {}) };
  }

  // One model turn. Resolves { text, toolCalls, finishReason, ms, firstTokenMs, usage }; rejects with
  // the signal's reason when aborted (steer or stop).
  async turn({ messages, tools, toolChoice, signal, onText, onThought, onToolCall, onRetry }) {
    const t0 = Date.now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Error(`model timeout after ${this.timeoutMs} ms`)), this.timeoutMs);
    const relay = () => ctl.abort(signal.reason);
    signal?.addEventListener("abort", relay, { once: true });
    try {
      if (signal?.aborted) throw signal.reason;
      if (!this.model || !String(this.model).trim()) {
        throw new Error(`${this.name}: no model name configured. Set a model name in Settings → Model.`);
      }
      const build = (c) => {
        const wantStream = c === this.cfg ? this.stream : (c.stream ?? true);
        const body = this.bodyFor(c, { messages, tools, stream: wantStream });
        if (toolChoice !== undefined) body.tool_choice = toolChoice;
        else if (tools?.length && this.toolChoice !== undefined && body.tool_choice === undefined) body.tool_choice = this.toolChoice;
        if (wantStream && this.streamUsage && body.stream_options === undefined) body.stream_options = { include_usage: true };
        return body;
      };
      const res = await this.post(build, ctl.signal, onRetry);
      const sentMs = Date.now() - t0; // request sent and answered with headers (retries included)
      // Whole JSON answer (stream: false, or a gateway that answered non-SSE anyway).
      if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
        const r = readNonStreamJson(await res.json(), { onText, onThought, onToolCall });
        const usage = { ...r.usage, bytes: res.sentBytes ?? 0 };
        addUsage(this.usage, usage);
        noteFirstTokenMs(this.cfg, sentMs);
        return { text: r.text, raw: r.raw, toolCalls: r.toolCalls, finishReason: r.finishReason, ms: Date.now() - t0, firstTokenMs: sentMs, sentMs, usage };
      }
      const acc = new ToolCallAccumulator(onToolCall);
      let text = "";
      let finishReason = null;
      let firstTokenMs = null;
      let reported = null;
      for await (const data of sseData(res.body)) {
        if (data === "[DONE]") break;
        const chunk = JSON.parse(data);
        if (chunk.usage) reported = chunk.usage; // the last chunk, often with no choices
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const d = choice.delta ?? {};
        if (d.content || d.tool_calls || d.reasoning_content || d.reasoning) firstTokenMs ??= Date.now() - t0;
        const thought = d.reasoning_content ?? d.reasoning ?? (isThought(d.extra_content) ? d.content : null);
        if (thought) onThought?.(thought);
        else if (d.content) { text += d.content; const v = d.content.replace(/<\/?thought>/g, ""); if (v) onText?.(v); }
        for (const tc of d.tool_calls ?? []) acc.add(tc);
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
      acc.finish();
      const usage = { ...readUsage(reported), bytes: res.sentBytes ?? 0 };
      addUsage(this.usage, usage);
      noteFirstTokenMs(this.cfg, firstTokenMs ?? sentMs);
      return { text: stripThought(text), raw: text, toolCalls: acc.calls, finishReason, ms: Date.now() - t0, firstTokenMs, sentMs, usage };
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      // A call that hung without a first token is still evidence that the model is slow right now.
      const waited = Date.now() - t0;
      if (waited >= 1000) noteFirstTokenMs(this.cfg, waited);
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", relay);
    }
  }
}

// Rate limits and overloads are retried with the server's delay (Retry-After, or Google's
// retryDelay), else exponential backoff; the wait is interruptible by stop and steer.
const RETRY = new Set([429, 502, 503, 504, 529]); // 502/504: gateway overload/timeout; 529: an overloaded Anthropic relay
const MAX_RETRIES = 4;

// A request that got no answer at all (Node's fetch rejects with "fetch failed": the connection
// was reset or timed out connecting, or the name did not resolve) is retried the same way: no
// response means the server never answered it. A refused connection is not retried (nothing
// listens there: a local model that is not running, reach.js). The error names the cause.
// With fallbacks, a provider that fails is not retried: the request moves to the next one at once
// (onRetry gets switched_to), and only the last candidate gets the retries above.
ChatBrain.prototype.post = async function post(build, signal, onRetry) {
  const list = this.candidates();
  for (let i = 0; ; i++) {
    const c = list[i];
    const last = i === list.length - 1;
    try {
      return await this.postTo(c, build(c), signal, onRetry, last ? MAX_RETRIES : 0);
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (last || !e.switches) throw e;
      if (list.length > 1) this.cool.set(c.name, Date.now() + COOL_MS);
      onRetry?.({ status: e.status ?? 0, error: e.why ?? null, from: c.name, switched_to: list[i + 1].name, wait_ms: 0, attempt: 0 });
    }
  }
};

ChatBrain.prototype.postTo = async function postTo(c, body, signal, onRetry, maxRetries) {
  const self = c === this.cfg;
  const key = self ? this.apiKey : resolveApiKey(c);
  const target = self ? { ...c, baseUrl: this.baseUrl } : c;
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await postChat(target, body, { key, signal });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      const why = netCause(e);
      if (/ECONNREFUSED/.test(why) || attempt >= maxRetries) {
        const tries = attempt ? `, ${attempt + 1} attempts` : "";
        throw Object.assign(new Error(`${c.name} (${target.baseUrl}) unreachable: ${e.message} (${why}${tries}). Check Settings → Model, start your local model server, or connect an MCP agent.`, { cause: e }), { switches: unanswered(e, signal) || /ECONNREFUSED/.test(why), why });
      }
      const wait = retryDelay(null, "", attempt);
      onRetry?.({ status: 0, error: why, wait_ms: wait, attempt: attempt + 1 });
      await sleepFor(wait, signal);
      continue;
    }
    if (res.ok) { res.sentBytes = Buffer.byteLength(JSON.stringify(body)); return res; }
    const text = await res.text();
    if (res.status === 400 && body.stream_options && /stream_options/.test(text)) {
      if (self) this.streamUsage = false; // this server does not know the field: send without it from now on
      body = { ...body };
      delete body.stream_options;
      attempt--;
      continue;
    }
    // failFast: a used-up quota is told to the user at once (failure.js), so it is not retried.
    if (!RETRY.has(res.status) || attempt >= maxRetries || (this.failFast && quotaGone(res.status, text))) throw Object.assign(new Error(`${c.name}: HTTP ${res.status} ${text.slice(0, 400)}`), { status: res.status, switches: switchesOn(res.status) });
    const wait = retryDelay(res.headers.get("retry-after"), text, attempt);
    const backoff = res.status === 504 ? Math.min(wait, 1500) : wait;
    onRetry?.({ status: res.status, wait_ms: backoff, attempt: attempt + 1 });
    await sleepFor(backoff, signal);
  }
};

const sleepFor = (ms, signal) => new Promise((ok, fail) => {
  const t = setTimeout(ok, ms);
  signal.addEventListener("abort", () => { clearTimeout(t); fail(signal.reason); }, { once: true });
});
