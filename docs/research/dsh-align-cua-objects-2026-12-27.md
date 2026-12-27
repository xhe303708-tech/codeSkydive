# DSH-align: explicit CUA app/window objects (2026-12-27)

## Summary

This lane adds an explicit object layer for DSH-CUA-aligned computer use:

- `Cua` owns an executor, an agent connection owner, and a per-instance monotonic operation id.
- `CuaApp` is a resolved application handle.
- `CuaWindow` represents exactly one top-level window and issues snapshot-scoped input.
- `CuaSnapshot` is an immutable observation bound to a capture id/token and one window.

The layer is additive. Existing `Runtime.call(...)`, `NativeExecutor` methods, and tool schemas
are unchanged. Callers that want explicit app/window handles use `Runtime.cua(owner)`.

## Modules

| File | Role |
|---|---|
| `src/cua/objects.js` | `Cua`, `CuaApp`, `createCua`; resolution and explicit-window verification; re-exports `CuaWindow`/`CuaSnapshot` |
| `src/cua/window.js` | `CuaWindow.observe` and `click`/`type`/`key`/`drag`/`scroll` |
| `src/cua/snapshot.js` | `CuaSnapshot`, mark lookup, AX-line fallback, stale-handle checks |
| `src/cua/inputs.js` | target validation, binding options, action result metadata |
| `src/cua/errors.js` | `stale-snapshot` and `window-not-found` error helpers |
| `src/cua/index.js` | public re-exports |

All files stay below the repository's 300-line hard limit.

## Public API

```js
const cua = runtime.cua("agent-session"); // or createCua(executor, { owner: "agent-session" })
const app = await cua.app("Calculator");    // { name, image, pid, windowId, ... }
const win = await app.mainWindow();        // or await app.window(explicitId)
const snap = await win.observe({ annotate: { som: true } });

const save = snap.element("Save");         // looks in token.marks, else parsed AX lines
const result = await win.click(save, { input: "background" });
await win.type("42", { input: "background" });
await win.key("Return", { input: "background" });
await win.drag([10, 10], [40, 40], { input: "background" });
await win.scroll({ element: save }, "down", 1, { input: "background" });
```

`CuaApp` convenience:

- `observe(opts)` observes the app's main window.
- `mainWindow()` verifies/returns a `CuaWindow` for the resolved main window. If resolution did
  not report a window id, the helper's `window` op supplies it.
- `window(windowId)` verifies the explicit id. The handle always carries `windowId`, `hwnd`,
  `handle`, the app reference, and `pid`.

`CuaWindow` fields: `application`/`app`, `windowId`/`hwnd`/`handle`, `pid`, `lastOpId`, and a
`snapshot`/`currentSnapshot` getter.

## Resolution and explicit window ownership

`cua.app(name)` calls `executor.resolveApp(name)` when present, otherwise `op("resolve")`.
The handle prefers `resolved.app` as the canonical request `name` used by `observeFrame`/`ax`,
keeps `resolved.image` when supplied, and carries `pid` and `windowId` from the resolver.

`app.window(id)` sends:

```js
executor.op("window", { app: app.name, window: id, pid: app.pid, opId }, 5000)
```

If the helper returns a different `windowId`/`window`/`hwnd`/`handle`, the call fails with a
`window-not-found` error. A missing window or a helper error also fails. There is no fallback to
the main window when an explicit id was requested. When no `op` method exists, the verification
falls back to `windowFrame`, `hitTest`, or `client.call("window", ...)`, still passing the
explicit window and pid.

## Snapshots and staleness

`CuaWindow.observe(opts)`:

1. Invalidates the window's current snapshot synchronously and increments its generation.
2. Calls `executor.observeFrame(app.name, { ...opts, window: handle, pid, opId })`.
3. Refuses a frame whose reported window id does not equal the explicit window.
4. Calls `executor.op("ax", { app: app.name, full, window: handle, pid, opId })` and stores the
   text in `executor.dumps` when that map/object is present.
5. Refuses the observation if a newer observation started meanwhile, then installs the snapshot.

Snapshot fields:

```js
{
  id, captureId,          // token.id, else helper frame capture_id, else AX capture_id, else local:<opId>
  window, windowId, hwnd, handle,
  generation, token, image, png, text,
  elements, marks, width, height,
  application, app, pid, opId, windowHandle,
}
```

`snapshot.element(idOrLabel)` returns a handle carrying `_snapshot`, `snapshot`, `snapshotId`,
`generation`, `window`, `opId`, `application`, and either `{ kind: "mark", mark, label, center,
bbox, ... }` or `{ kind: "ax", index, id, label, text, role, raw, ... }`.

- When the frame token has non-empty `marks`, lookup uses those marks (id/mark, id, label, name,
  text).
- When there are no marks, numbered AX lines are parsed with `parseAxLine`.
- A numeric id/label first matches a mark id, then an AX index.
- Calling `element()` on a stale snapshot throws `stale-snapshot` before doing a lookup.
- Passing a stale element, stale `{element}`, `{mark}` absent from the current marks, or a
  snapshot belonging to another window to any input throws `stale-snapshot` before dispatch.

Each window has its own state (`current`, `generation`), shared by all `CuaWindow` handles for
the same `(app, pid, handle)`. Observing window A does not invalidate window B; using B's
snapshot/element on A does.

## Input binding and operation metadata

Every input requires the window's current snapshot. Resolution happens before the executor call:

- `[x, y]` -> coordinate target in snapshot image pixels.
- snapshot element handle / `{ element: handle }` / `{ element: idOrLabel }` ->
  - mark elements -> `{ mark: id }` for `click`; mark centre for `scroll`/`drag`
  - AX elements -> numeric AX index
- `{ mark: id }` -> verified against the current snapshot, then same as above.

Every executor input receives options merged over the caller's options, with binding fields
winning over caller overrides:

```js
{
  window: win.handle, pid: win.pid,
  token: snap.token, tokenId: snap.id, captureId: snap.id, snapshotId: snap.id,
  generation: snap.generation, size: { width, height }, opId,
  // caller's signal/input/mode/useSystemInput/route/modifiers/etc. are preserved
}
```

The `NativeExecutor`/input-modes path forwards these to helper requests:

- `click`, `drag`, `scroll`: `window`, `pid`, `capture_id`, `size`, and `opId` through
  `overrideBound`; mark clicks also carry `capture_id` for helper-side mark validation.
- `type`, `key`: `window`, `pid`, `capture_id`, `size`, and `opId` through `bindingArgs`.

`CuaWindow.key` supports both executor shapes: `key(app, key, repeat, opts)` (native) and
`key(app, key, opts)` (simple fakes). Repeat comes from `opts.repeat`.

Each public operation allocates one id from the Cua instance: `"<owner>:<n>"`, starting at 1.
The id is attached to returned handles/snapshots, action results (`opId`, `operationId`), and
helper request arguments where supported. Action results also carry `window`, `pid`,
`snapshotId`, `captureId`, `dispatched: true` (unless the reply explicitly says otherwise), and
the executor reply (object fields merged, primitive value under `value`/`result`).

## Connection isolation

Every `Cua` operation runs inside
`runWithConnection(this.owner, fn)` from `src/executor/connection-context.js`. This keeps
resolver calls, window checks, frame/AX reads, and inputs on the same owner context so the
protocol layer's per-agent client isolation applies without changing any executor API.

## Runtime and native ops changes

- `src/tools.js`: `Runtime.cua(owner = "default")` caches one `Cua` per
  `(executor, owner)` in a `WeakMap`. A new executor gets a fresh entry. Owner whitespace is
  trimmed; empty/null owners use `"default"`.
- `src/executor/native/frame-ops.js`: `observeFrame(app, opts)` forwards optional `window`,
  `pid`, and `opId` to the helper `frame` op. `capture(...)` accepts optional `window`/`pid`
  via the sixth `opts` argument (also an options object in the second position and positional
  window id in the sixth position with optional pid seventh while preserving existing call
  signatures). `screenText`
  forwards them. Bare calls keep their previous request shape.
- `src/executor/native/element-ops.js`: `windowFrame(app, opts = {})` and
  `elementCentre(app, want, opts = {})` forward optional `window` and `pid`.

## Tests and validation

New offline test files (fake executors, fake helper over a local pipe; no real desktop, CUA,
audio, UAC, or live input):

- `test/cua-objects.test.js`: canonical app resolution; explicit window binding and fallback
  refusal; snapshot fields and AX/mark element mapping; stale invalidation before dispatch;
  cross-window rejection; observation window-mismatch rejection; mainWindow helper lookup.
- `test/cua-objects-inputs.test.js`: all five input methods; binding metadata and unique opIds;
  caller option forwarding and binding-override protection; AX capture-id/local-id fallback;
  missing element/mark/point validation; key signature compatibility.
- `test/cua-objects-runtime.test.js`: `Runtime.cua` caching per owner/executor and
  `currentConnectionOwner()` propagation; frame/element optional window/pid/opId forwarding and
  unchanged bare requests.
- `test/cua-objects-native.test.js`: `Cua` over `NativeExecutor` + fake JSON-lines helper;
  asserts explicit `window`, `pid`, `size`, `capture_id`, and `opId` on `frame`, `ax`, `click`,
  `type`, `key`, `drag`, and `scroll` helper requests; stale click suppression and
  wrong-window fallback rejection.

Validation run:

```text
node --test test/cua-objects.test.js test/cua-objects-inputs.test.js \
  test/cua-objects-runtime.test.js test/cua-objects-native.test.js
# 13 tests passed, 0 failed
```

The full `node test/run.js` run while other lanes were still editing reported 1222 tests:
1213 passed, 7 skipped, and 2 unrelated failures in other lanes' in-progress areas:
`test/native-concurrent.test.js` ("each request resets only its app", protocol reset/channel
behavior) and `test/win-native-bridge.test.js` ("route defaults to auto", input-mode default
route). The new CUA test files and focused frame/element tests pass.

## Residual gaps

- The Windows helper's `resolve::bind_window` binds an explicit HWND owned by the resolved
  app (or asserted owner pid). The macOS Swift router currently resolves the main window for
  `window`/`frame`/`ax`; this JS layer detects a returned-window mismatch and refuses it rather
  than falling back, but non-main-window observation on macOS needs a helper-side change in a
  later lane.
- Stale checks are JS-side for CUA handles plus the helper's existing capture-id checks. The
  helper still owns final stale-mark/AX-index validation; a fake executor that ignores
  `captureId` cannot be protected from JS.
- `CuaApp` intentionally has no `close`/app-lifecycle operation; use the existing executor
  lifecycle APIs for app management.
- The snapshot image/token binding is offline-tested only; real desktop validation is left to
  the host queue/end-to-end lane.
- Action results carry dispatch metadata only. They are not proof that the UI changed; callers
  should take a fresh observation to verify effects.
