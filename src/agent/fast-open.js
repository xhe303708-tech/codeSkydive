// A pure "open <app>" voice take whose app EarlyActions already opened while the user was still
// speaking ("打开浏览器", "open Notepad", "嗯，打开计算器吧"). There is no further task for the
// planner: the action already happened and was verified by the early open, so this run finishes
// without a model turn and shows the virtual cursor click on the opened window.
import { randomUUID } from "node:crypto";
import { withContext } from "./thread.js";
import { approachEvent, clickEvent, localVisualTarget } from "./local-visual.js";

const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const MODES = ["continue", "new", "same"];

/** Success line in the user's language (Chinese words without kana get Chinese, else English). */
export function openDoneText(instruction, display) {
  const zh = HAN.test(String(instruction ?? "")) && !KANA.test(String(instruction ?? ""));
  return zh ? `已打开 ${display}。` : `Opened ${display}.`;
}

/**
 * Finish a pure-open run without a model: publish approach + click at the opened window's top strip
 * (when its frame is available), then final/done. Events go out after the HTTP reply so a HUD
 * subscribing by run id sees the whole sequence.
 */
export function fastOpenRun(runs, instruction, app, display, context, threadMode = "continue", action = null) {
  const t0 = Date.now(), id = randomUUID(), text = openDoneText(instruction, display || app);
  const zh = HAN.test(String(instruction ?? "")) && !KANA.test(String(instruction ?? ""));
  let thread = null;
  try {
    thread = runs.threads.pick(MODES.includes(threadMode) ? threadMode : "continue");
    thread.activate?.();
    thread.busy = true;
    thread.lastActive = Date.now();
    thread.push({ role: "user", content: withContext(instruction, context) }, { kind: "instruction", run: id });
  } catch { thread = null; }
  let resolveClosed;
  const closed = new Promise((resolve) => { resolveClosed = resolve; });
  const run = { id, instruction, threadId: thread?.id ?? null, said: [instruction], provider: undefined, fastOpen: true, result: null, stopped: false, closed };
  run.steer = () => {};
  run.stop = () => { run.stopped = true; };
  run.release = () => { thread = null; };
  runs.runs.set(id, run);
  runs.evictOverflowRuns?.();
  runs.active = run;
  const emit = (ev) => runs.publish({ ...ev, run_id: id, t: Date.now() });
  let finished = false;
  const complete = (ok, msg, state) => {
    if (finished) return;
    finished = true;
    const ms = Date.now() - t0;
    run.result = { ok, text: msg, state, turns: 0, tool_calls: 0, ms };
    try { thread?.push({ role: "assistant", content: msg }, { kind: "answer", run: id }); if (thread) { thread.busy = false; thread.lastActive = Date.now(); } } catch { /* best effort */ }
    try { runs.memory?.remember?.(run); } catch { /* best effort */ }
    try { thread?.save?.(thread); } catch { /* best effort */ }
    emit({ type: "final", ok, text: msg, turns: 0, tool_calls: 0, ms, thread_id: run.threadId, ...(ok ? {} : { code: "open_failed" }) });
    emit({ type: "status", state });
    runs.rt.log?.(`agent fastopen ${app} for "${String(instruction).slice(0, 40)}" in ${ms} ms`);
    run.release();
    resolveClosed(run.result);
  };
  setTimeout(async () => {
    if (run.stopped) { complete(false, zh ? "已停止。" : "Stopped.", "stopped"); return; }
    const label = display || app;
    // A typed desktop command started its click in this run: wait for the pointer gate and the
    // shortcut launch before reporting the result, exactly as the live-voice early path already did.
    if (action) await action.opening;
    if (run.stopped) { complete(false, zh ? "已停止。" : "Stopped.", "stopped"); return; }
    if (action?.failed) { complete(false, zh ? `未能打开 ${label}。` : `Could not open ${label}.`, "error"); return; }
    const icon = action?.icon ?? context?.earlyIcon;
    if (icon) {
      // The desktop icon was clicked during the voice take. Keep the same cursor owner and position
      // instead of moving it to the opened window; the run now owns the pointer's 30-second trail.
      emit({ type: "step", app, action: "open", point: [icon.x, icon.y], x: icon.x, y: icon.y,
        window: icon.window, window_frame: icon.frame, label, agent: "codeSkydive", agent_id: "desktop-open" });
      complete(true, text, "done");
      return;
    }
    // A desktop shortcut was launched directly and may still be starting. Its name is not an executable
    // path, so a resolving read could launch it a second time; show the cursor only after its window exists.
    const desktop = action ? !!action.desktop : !!context?.earlyDesktop;
    const visible = action ? !!action.visible : !!context?.earlyVisible;
    const target = desktop && !visible ? null : await localVisualTarget(runs, app);
    if (run.stopped) { complete(false, zh ? "已停止。" : "Stopped.", "stopped"); return; }
    if (target) emit(approachEvent(app, label, target.point, "local-open", target));
    emit(target ? clickEvent(app, label, target.point, "local-open", target) : { type: "step", app, action: "open", label, agent: "codeSkydive", agent_id: "local-open" });
    complete(true, text, "done");
  }, 0);
  return run;
}
