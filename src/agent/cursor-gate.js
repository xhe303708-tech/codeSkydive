// A pointer gesture can be visible before its input only if the input waits for the HUD's animator.
// The HUD keeps an SSE stream open with ?cursor=1; without such a listener (tests, CLI, a hidden app)
// waits return immediately and nothing slows down.
const pending = new Map();
let listeners = 0;
let sequence = 0;

export function openCursorClient() { listeners++; }
export function closeCursorClient() { listeners = Math.max(0, listeners - 1); }
export function cursorAvailable() { return listeners > 0; }
export function cursorListenerCount() { return listeners; }
export function cursorPendingCount() { return pending.size; }
export function cursorId() { return `cursor-${process.pid}-${++sequence}`; }

export function waitCursor(id, timeoutMs = 1500) {
  if (!id || listeners <= 0 || pending.has(id)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pending.delete(id); resolve(false); }, timeoutMs);
    pending.set(id, () => { clearTimeout(timer); resolve(true); });
  });
}

export function ackCursor(id) {
  const done = pending.get(String(id ?? ""));
  if (!done) return false;
  pending.delete(String(id));
  done();
  return true;
}
