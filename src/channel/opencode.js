// `codeskydive opencode`: OpenCode CLI (the `opencode` command) as the command bar's decider. OpenCode has no
// Claude Code channels, so this launcher holds the channel stream itself and feeds each task/correction to an
// OpenCode session:
//   service -> launcher  GET /channel/attach (SSE), the same tasks and corrections Claude Code gets
//   launcher -> opencode  one `opencode run --format json --auto` prompt per turn (--session keeps the thread)
//   opencode's agent     the <session dir>/opencode.json custom agent: the same system prompt and server
//                        instructions a Claude Code decider reads (instructions.js), and permission only for
//                        the codeskydive_* MCP tools
//   opencode -> service  observe, act, open_app and reply through the `codeskydive` MCP server, the channel
//                        bridge in tools-only mode (`codeskydive channel --tools-only`)
// The managed host (hostOpencodeDecider) starts this when agent.decider is "opencode" and stops it when the
// decider changes; `codeskydive opencode` runs it directly in a terminal.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { platform } from "../platform/index.js";
import { loadConfig } from "../config.js";
import { agentSettings } from "../agent/settings.js";
import { channelTag } from "../agent/standby.js";
import { instructions, systemPrompt } from "./instructions.js";
import { extractFlag } from "./launch.js";

const BIN = resolve(fileURLToPath(new URL("../../bin/codeskydive.js", import.meta.url)));
export const SERVER = "codeskydive";
export const AGENT = "codeskydive-decider";

const setting = (env, key, name, dflt = "") => {
  if (env[key]) return env[key].trim();
  try { return String(loadConfig(env).agent?.[name] ?? dflt).trim(); } catch { return dflt; }
};

// OpenCode itself: CODESKYDIVE_OPENCODE_BIN, else the per-user npm install on Windows, else `opencode` on PATH.
export function opencodeBin(env = process.env) {
  if (env.CODESKYDIVE_OPENCODE_BIN) return env.CODESKYDIVE_OPENCODE_BIN;
  if (platform.name === "win32" && env.APPDATA) {
    const exe = join(env.APPDATA, "npm", "node_modules", "opencode-ai", "bin", "opencode.exe");
    if (existsSync(exe)) return exe;
    const cmd = join(env.APPDATA, "npm", "opencode.cmd");
    if (existsSync(cmd)) return cmd;
  }
  return "opencode";
}

export function opencodeVersion(bin, env = process.env) {
  try { return execFileSync(bin, ["--version"], { windowsHide: true, env }).toString().trim(); } catch { return ""; }
}

// The text of one turn: what Claude Code gets as a channel message.
export const turnText = (msg) => channelTag(msg.type === "steer" ? { ...msg, text: `Correction for the task in progress:\n${msg.text}` } : msg);

// The system prompt of the deciding agent: the command-bar instructions plus the MCP server's own instructions.
export const agentPrompt = (name = platform.name) => `# codeSkydive command-bar decider

${systemPrompt(name)}

The ${SERVER} MCP server's instructions (the codeskydive server's instructions):

${instructions(name)}
`;

// The project config OpenCode loads in <session dir>. `permission` (V1, OpenCode 1.x) is ordered with the
// catch-all first and the specific allow last, so only the codeskydive MCP tools are callable; OpenCode's
// built-in shell/file tools stay off (a decider must drive the UI, not script the task).
export function configFor({ node = process.execPath, bin = BIN, port = 18790, token = "", name = platform.name } = {}) {
  const environment = { CODESKYDIVE_PORT: String(port), ...(token ? { CODESKYDIVE_TOKEN: token } : {}) };
  return {
    $schema: "https://opencode.ai/config.json",
    agent: {
      [AGENT]: {
        description: "Decides codeSkydive command-bar tasks with the codeskydive MCP tools only.",
        mode: "primary",
        system: agentPrompt(name),
        permission: { "*": "deny", "codeskydive_*": "allow" },
      },
    },
    mcp: {
      servers: {
        [SERVER]: {
          type: "local",
          command: [node, bin, "channel", "--tools-only"],
          environment,
          timeout: { execution: 120000 },
        },
      },
    },
  };
}

export const sessionDir = () => join(process.env.CODESKYDIVE_LOG_DIR ?? platform.stateDir(), "opencode");

export function writeConfig(dir = sessionDir(), opts = {}) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "opencode.json");
  writeFileSync(file, JSON.stringify(configFor(opts), null, 2));
  return file;
}

export function runArgs(extra = [], { model = "", session = "", agent = AGENT } = {}) {
  const ownModel = model && !extractFlag(extra, "model") ? ["-m", model] : [];
  const ownAgent = extractFlag(extra, "agent") ? [] : ["--agent", agent];
  const ownSession = session && !extractFlag(extra, "session") ? ["--session", session] : [];
  return ["run", "--format", "json", "--print-logs", "--auto", ...ownAgent, ...ownSession, ...ownModel, ...extra];
}

// An error event from `opencode run --format json`.
export function errorFromEvent(error) {
  if (typeof error === "string") return error;
  const text = error?.data?.message ?? error?.message ?? error?.name;
  return typeof text === "string" ? text : JSON.stringify(error ?? "OpenCode error");
}

// A fatal log line from stderr (`--print-logs`): model/API errors, including the one that used to leave the
// CLI alive at "planning". Non-error log lines return "".
export function errorFromLogLine(line) {
  const s = String(line ?? "");
  if (!/level=ERROR|AI_APICallError|Free usage limit|Unexpected server error|stream error/i.test(s)) return "";
  const field = /(?:error\.error|error)="((?:\\.|[^"\\])*)"/.exec(s)?.[1] ?? /(?:error\.error|error)=([^\s]+)/.exec(s)?.[1];
  let text = field ?? s;
  text = text.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  return text.split("\n")[0].trim().slice(0, 500);
}

// The user-facing failure sent back through reply(done: false). Keep it short, in the task's language.
export function failureText(taskText, error) {
  const zh = /[\u4e00-\u9fff]/.test(String(taskText ?? ""));
  const raw = String(error ?? "").replace(/\s+/g, " ").trim();
  if (/free usage limit/i.test(raw)) {
    return zh
      ? "OpenCode 免费模型额度已用完，任务没有执行。请在 设置 → 模型 → OpenCode 模型 里换一个免费模型，或登录 OpenCode 账号后使用账号模型。"
      : "OpenCode's free model limit has been reached, so the task did not run. Pick another free model in Settings > Model > OpenCode model, or log in to OpenCode and use account models.";
  }
  const short = raw.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 180);
  return zh ? `OpenCode 执行失败，任务未完成：${short}` : `OpenCode failed and the task was not finished: ${short}`;
}

async function reportFailure({ base, headers, runId, taskText, error, log }) {
  if (!runId) return;
  const text = failureText(taskText, error);
  try {
    const r = await fetch(`${base}/channel/call`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "reply", arguments: { run_id: runId, text, done: false, standby: false } }),
    });
    log(`failure reply ${r.status}`);
  } catch (e) { log(`failure reply rejected: ${e.message}`); }
}

// One `opencode run` prompt as JSON events: captures the session id (for the next turn) and logs a short trace.
// The CLI can stay alive after an API error, so fatal output or the safety timeout ends the child and resolves.
function promptOnce({ bin, args, cwd, env, log, text, onSession, onChild }) {
  return new Promise((done) => {
    const child = spawn(bin, [...args, text], { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    onChild(child);
    let out = "";
    let err = "";
    let settled = false;
    let failure = "";
    let killTimer = null;
    let stopTimer = null;
    let timeout = null;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(stopTimer);
      clearTimeout(timeout);
      done({ code, error: failure });
    };
    const fail = (message) => {
      if (!failure) {
        failure = String(message || "OpenCode error").replace(/\s+/g, " ").trim().slice(0, 600);
        log(`opencode failed: ${failure}`);
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try { child.kill(); } catch { /* already gone */ }
          stopTimer = setTimeout(() => finish(1), 1500);
        }, 600);
      }
    };
    timeout = setTimeout(() => fail("OpenCode did not finish within 5 minutes"), 5 * 60_000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      out += chunk;
      let i;
      while ((i = out.indexOf("\n")) >= 0) {
        const line = out.slice(0, i).trim();
        out = out.slice(i + 1);
        if (!line) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (e.sessionID) onSession(e.sessionID);
        if (e.type === "text" && e.part?.text) log(`opencode text: ${String(e.part.text).replace(/\s+/g, " ").slice(0, 240)}`);
        else if (e.type === "step_finish") log(`opencode turn ${e.part?.reason ?? "done"}`);
        else if (e.type === "error") fail(errorFromEvent(e.error));
        else if (e.type === "tool" || e.type === "tool_use") log(`opencode tool ${e.part?.tool ?? e.part?.name ?? ""}`);
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      err += chunk;
      let i;
      while ((i = err.indexOf("\n")) >= 0) {
        const line = err.slice(0, i);
        err = err.slice(i + 1);
        const message = errorFromLogLine(line);
        if (message) fail(message);
      }
    });
    child.once("error", (e) => {
      if (!failure) failure = `could not start OpenCode: ${e.message}`;
      log(`opencode: ${e.message}`);
      finish(1);
    });
    child.once("exit", (code) => {
      if (!settled) {
        if (err.trim()) { const message = errorFromLogLine(err); if (message) fail(message); }
        if (!failure && code) failure = `opencode run exited with code ${code}`;
        finish(failure ? (code || 1) : (code ?? 0));
      }
    });
  });
}

// One launcher attached to the channel: serial prompts, one OpenCode session, a steer replaces the run in progress.
export function startOpencodeDecider({ base, headers = {}, port = 18790, env = process.env, log = () => {}, extra = [], model = "", name = platform.name }) {
  const bin = opencodeBin(env);
  const dir = sessionDir();
  writeConfig(dir, { node: process.execPath, bin: BIN, port, token: env.CODESKYDIVE_TOKEN ?? "", name });
  const ctl = new AbortController();
  const queue = [];
  let session = "";
  let child = null;
  let pumping = false;
  let steerKill = false;
  let activeRunId = "";
  let version = "?";
  try {
    const v = opencodeVersion(bin, env);
    if (v) version = v;
  } catch { /* the first prompt reports the missing binary */ }

  const pump = async () => {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length && !ctl.signal.aborted) {
        const turn = queue.shift();
        steerKill = false;
        const res = await promptOnce({
          bin, args: runArgs(extra, { model, session }), cwd: dir, env, log, text: turn.text,
          onSession: (id) => { session = id; },
          onChild: (c) => { child = c; },
        });
        child = null;
        const abortedBySteer = steerKill;
        steerKill = false;
        log(`opencode run exited (${res.code})${res.error ? `: ${res.error.slice(0, 160)}` : ""}${session ? ` session ${session}` : ""}`);
        if (!abortedBySteer && !ctl.signal.aborted && (res.error || res.code !== 0)) {
          await reportFailure({ base, headers, runId: turn.runId, taskText: turn.text, error: res.error || `opencode exited with code ${res.code}`, log });
        }
      }
    } finally { pumping = false; }
  };

  const enqueue = (msg) => {
    const runId = String(msg.run_id ?? activeRunId);
    if (msg.run_id) activeRunId = String(msg.run_id);
    if (msg.type === "steer" && child) {
      steerKill = true;
      try { child.kill(); } catch { /* already gone */ }
      queue.length = 0;
    }
    queue.push({ text: turnText(msg), runId });
    void pump();
  };

  const attach = async () => {
    const bridge = randomUUID();
    const query = `client=${encodeURIComponent(`opencode/${version}`)}&bridge=${bridge}${model ? `&model=${encodeURIComponent(model)}` : ""}`;
    while (!ctl.signal.aborted) {
      try {
        const r = await fetch(`${base}/channel/attach?${query}`, { headers: { ...headers, accept: "text/event-stream" }, signal: ctl.signal });
        if (r.ok) {
          log(`attached (bridge ${bridge.slice(0, 8)})`);
          let sse = "";
          for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
            sse += chunk;
            let i;
            while ((i = sse.indexOf("\n\n")) >= 0) {
              const data = sse.slice(0, i).split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
              sse = sse.slice(i + 2);
              if (!data) continue;
              let msg;
              try { msg = JSON.parse(data); } catch { continue; }
              log(`-> opencode ${msg.type} ${msg.run_id ?? ""}`);
              enqueue(msg);
            }
          }
        }
      } catch (e) { if (!ctl.signal.aborted) log(`channel: ${e.message}`); }
      if (!ctl.signal.aborted) await new Promise((ok) => setTimeout(ok, 500));
    }
  };
  void attach();

  return {
    stop() {
      ctl.abort();
      queue.length = 0;
      if (child) { try { child.kill(); } catch { /* already gone */ } child = null; }
    },
  };
}

// The service-managed decider: start when agent.decider is "opencode", stop when it changes. OpenCode missing
// keeps it idle (the app reports that in Settings); saving/fixing the decider restarts the service.
export function hostOpencodeDecider(rt, { port = 18790, env = process.env, log = (m) => rt.log?.(`opencode decider: ${m}`) } = {}) {
  let running = null;
  const sync = (decider) => {
    const want = decider === "opencode";
    if (want && !running) {
      const bin = opencodeBin(env);
      if (!opencodeVersion(bin, env)) {
        log(`OpenCode CLI not found (${bin}); decider stays idle`);
        return;
      }
      const model = setting(env, "CODESKYDIVE_OPENCODE_MODEL", "opencodeModel");
      const headers = env.CODESKYDIVE_TOKEN ? { authorization: `Bearer ${env.CODESKYDIVE_TOKEN}` } : {};
      running = startOpencodeDecider({ base: `http://127.0.0.1:${port}`, headers, port, env, log, model });
      log("started");
    } else if (!want && running) {
      running.stop();
      running = null;
      log("stopped");
    }
  };
  sync(agentSettings(rt).decider ?? "auto");
  return { sync, stop() { if (running) { running.stop(); running = null; } } };
}

// `codeskydive opencode [-- <opencode args>]`: the launcher itself, reconnecting until interrupted.
export async function launchOpencode(extra = [], { env = process.env, log = (m) => console.error(`codeskydive opencode: ${m}`) } = {}) {
  const port = Number(env.CODESKYDIVE_PORT || 18790);
  const base = `http://127.0.0.1:${port}`;
  const headers = env.CODESKYDIVE_TOKEN ? { authorization: `Bearer ${env.CODESKYDIVE_TOKEN}` } : {};
  const model = setting(env, "CODESKYDIVE_OPENCODE_MODEL", "opencodeModel");
  const decider = startOpencodeDecider({ base, headers, port, env, log, extra, model });
  await new Promise((resolve) => {
    const stop = () => { decider.stop(); resolve(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
