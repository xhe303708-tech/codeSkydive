// Async-local owner of a native helper connection. Each agent gets its own named-pipe connection to the
// shared helper (and therefore its own request/operation IDs, pending map, cancel/quarantine state),
// while the helper's per-window state and gesture lanes keep operating on one desktop. Calls made outside
// any agent context use the default connection for backwards compatibility with single-client callers.
import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage();

export function normalizeConnectionOwner(owner) {
  const s = owner == null ? "" : String(owner).trim();
  return s || "default";
}

export function runWithConnection(owner, fn) {
  return storage.run(normalizeConnectionOwner(owner), fn);
}

export function currentConnectionOwner() {
  return storage.getStore() ?? "default";
}
