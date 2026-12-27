// Whole (non-streaming) chat completion answers -> the same shape a streamed turn produces, used when
// a provider has stream: false (for relays whose SSE streaming drops tool calls or hangs). Feeds the
// shared ToolCallAccumulator so onToolCall fires exactly once per tool call, with arguments repaired.
import { ToolCallAccumulator, readUsage, stripThought } from "./chat-stream.js";

export function readNonStreamJson(json, { onText, onThought, onToolCall } = {}) {
  const choice = json?.choices?.[0] ?? {};
  const msg = choice.message ?? choice; // a few gateways omit the message wrapper
  const thought = msg.reasoning_content ?? msg.reasoning;
  if (thought) onThought?.(String(thought));

  let raw = "";
  if (typeof msg.content === "string") raw = msg.content;
  else if (Array.isArray(msg.content)) raw = msg.content.filter((c) => c?.type === "text" || typeof c === "string").map((c) => (typeof c === "string" ? c : c.text ?? "")).join("");
  if (raw) onText?.(raw.replace(/<\/?thought>/g, ""));

  const acc = new ToolCallAccumulator(onToolCall);
  for (const [i, tc] of (msg.tool_calls ?? []).entries()) {
    const args = typeof tc.function?.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function?.arguments ?? {});
    acc.add({
      index: i, id: tc.id ?? `call_${i}`, type: tc.type ?? "function",
      ...(tc.extra_content && { extra_content: tc.extra_content }),
      function: { name: tc.function?.name ?? "", arguments: args || "{}" },
    });
  }
  acc.finish();
  const usage = readUsage(json?.usage);
  return { text: stripThought(raw), raw, toolCalls: acc.calls, finishReason: choice.finish_reason ?? (acc.calls.length ? "tool_calls" : "stop"), usage };
}
