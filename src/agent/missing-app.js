// A planner that keeps observing an app the helper cannot find never progresses: the target may not
// exist, and the model rarely stops retrying it. The third failed observe of the same missing app
// ends the run with a clear answer instead of spending the whole turn budget.
const MISSING = /no running app or program named/i;

export function missingAppFailure() {
  const counts = new Map();
  return {
    // Feed one finished tool result; `args.app` identifies the app the model asked for.
    note(name, args, out, ok) {
      const app = typeof args?.app === "string" ? args.app.trim() : "";
      if (!app) return;
      const key = app.toLowerCase();
      if (ok) { counts.delete(key); return; }
      if (name !== "observe" || !MISSING.test(out?.text ?? "")) return;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count >= 3) out.missingTarget = app;
    },
  };
}

/** The answer the user sees when the run stops because the named app was never found. */
export function missingAppAnswer(app, said = []) {
  const words = said.join(" ");
  const zh = /\p{Script=Han}/u.test(words) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(words);
  const why = zh ? `找不到“${app}”：没有正在运行的应用或窗口叫这个名字。请确认名称，或先打开它再试。`
    : `no running app or window named "${app}" was found; check the name, or open it and ask again.`;
  return (zh ? "未完成：" : "Not done: ") + why;
}
