// Abort and deadline helpers shared by the plan engine and its local waits. Only model calls are
// raced with an AbortSignal; executor calls run inside the Runtime queue and must settle in order.
export function abortError(signal) {
  return signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason ?? "aborted"));
}

export function checkAbort(signal) { if (signal?.aborted) throw abortError(signal); }

export function sleep(ms, signal) {
  return new Promise((ok, fail) => {
    if (signal?.aborted) return fail(abortError(signal));
    const t = setTimeout(() => { signal?.removeEventListener("abort", stop); ok(); }, ms);
    const stop = () => { clearTimeout(t); fail(abortError(signal)); };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export function raceAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(abortError(signal));
  }
  return new Promise((ok, fail) => {
    const onAbort = () => { promise.catch(() => {}); fail(abortError(signal)); };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener("abort", onAbort); ok(v); },
      (e) => { signal.removeEventListener("abort", onAbort); fail(e); },
    );
  });
}

// A per-call deadline that also follows the request's own AbortSignal. A vision call can be cut
// off exactly when the wait's time is up; the executor is never raced this way.
export function deadline(signal, ms) {
  const ctl = new AbortController();
  let timedOut = false;
  const forward = () => ctl.abort(signal?.reason ?? new Error("aborted"));
  if (signal?.aborted) forward();
  else signal?.addEventListener("abort", forward, { once: true });
  const timer = setTimeout(() => { timedOut = true; ctl.abort(new Error("wait timeout")); }, Math.max(0, ms));
  return {
    signal: ctl.signal,
    get timedOut() { return timedOut; },
    stop() { clearTimeout(timer); signal?.removeEventListener("abort", forward); },
  };
}
