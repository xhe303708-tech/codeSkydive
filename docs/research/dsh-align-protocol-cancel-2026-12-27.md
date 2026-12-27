# DSH-CUA alignment: per-agent helper connections + cooperative cancel/quarantine

Date: 2026-12-27. Scope: Windows native helper request protocol (`native-win/`), `NativeClient` and
per-agent wiring (`src/executor/native/client.js`, `src/tool-dispatcher.js`, `src/agent/runs.js`,
`src/executor/native/lifecycle-ops.js`). No live desktop/UI/CUA/audio actions were performed.

## 1. What changed

### Rust helper (all files <= 300 lines)

| File | Change |
|---|---|
| `native-win/src/win/cancel.rs` (new) | Portable std-only `Registry` (per connection), `Token` (atomic cancelled/finished), `JobCtx`, thread-local guard (`enter`), `is_cancelled()`, `checkpoint() -> Result<(), OpError>`, `sleep()` (20 ms checkpoints), `cancel_ack()`, bounded finished-id memory (128), unit tests. |
| `native-win/src/win/pipe.rs` | One `Registry` per client connection. Reader parses each line: `op:"cancel"` is answered on the reader thread (no `Inflight`, no worker queue) with `{id, ok:true, cancelled, finished, found, target}`; every normal request gets a `JobCtx` (registered token + key) before `submit_with_ctx`. |
| `native-win/src/win/worker.rs` | Pool now runs with a per-job `JobCtx`: skips cancelled queued ops immediately with `cancelled: queued request cancelled`, installs the thread-local guard around `router.handle`, always removes the registry entry (`ctx.finish()`, also on panic/parse error). |
| `native-win/src/lanes.rs` | Additive `Pool::start_with_ctx` / `Pool::submit_with_ctx`; existing `Pool::start`/`submit`/`call` and all lane tests unchanged. |
| `native-win/src/win/router.rs` | Checkpoints at `handle` entry, before dispatch, after gate acquisition for `focus_session`/`raise`, before/after `open`. |
| `native-win/src/win/router_input.rs` | Checkpoints at `input` entry, after the user-busy wait, after gesture-lane and GATE acquisition, at `input_held`, `run_input`, `physical_click`, and after `LateVerify.finish`. |
| `native-win/src/win/apps.rs` | `wait_for` is a `Result` and checkpoints every 100 ms (launch wait up to 12 s); `resolve` checks before/after the exclusive launch gate and restores focus if a launch failed after taking it. |
| `native-win/src/input/*.rs` | `mouse.rs`: click-loop top, hold sleep via `cancel::sleep` (emits the matching button-up on cancel), press_ready wait loop. `drag.rs`: before move, before press, between interpolation steps (RAII `DragGuard` releases button/modifiers on cancel). `keyboard.rs`: before clipboard mutation, during paste wait, after clipboard restore, entry. `send.rs`: `with_mods` entry, click/drag/scroll loops, unicode text chunks, drag cancel releases left button. `post.rs`: `with_mods`, click/wheel/text loops, drag cancel posts `WM_LBUTTONUP`. `verify.rs`: LateVerify sampling loop stops early. `foreground.rs`: `ensure_for_click`, `touch`, `begin`, `focus_session_op`. `brief_focus.rs`: `guard_user_busy` loop and `run_brief` before/after the gate and before the gesture (normal focus/cursor cleanup still runs). |

### JS

| File | Change |
|---|---|
| `src/executor/native/client.js` | `Channel` per owner (socket, opening, pending Map, nextId, chunks, closed/quarantined/lastQuarantine); `NativeClient.channel(owner)`, `call(op,args,{timeoutMs,launch,signal,owner})`; cancel control request + ack wait + quarantine; `cancelGraceMs` option (default 500). Legacy `sock`, `open`, `attach`, `data`, `line` act on the default channel; `pending`, `chunks`, `nextId` getters expose the default channel; `connected` follows the ambient owner (default outside any context); `close()` closes every owner channel. |
| `src/tool-dispatcher.js` | `call()` computes `who = owner ?? "client:"+client` and wraps the whole call (discovery, grant check, scheduler + engine work) in `runWithConnection(who, ...)`; body moved to `dispatch()`. |
| `src/agent/runs.js` | `RunManager.start()` runs `startRun()` (built-in AgentRun, fast-open/web, resident, delegate-from-start) under `runWithConnection("agent:built-in", ...)`. |
| `src/executor/native/lifecycle-ops.js` | `reset()` guard checks any connected owner channel (not only the legacy default socket), so per-request reset still reaches the helper for `client:*`, `session:*` and `agent:built-in` owners. |

## 2. Connection model (per-Agent isolation)

- Owner resolution in `NativeClient.call`: `owner` option -> `currentConnectionOwner()` (AsyncLocalStorage) -> `"default"`.
  Names are normalized by `normalizeConnectionOwner` (blank/null -> `"default"`).
- Each owner has an independent `Channel`: own socket to the same helper pipe path, own pending map,
  own monotonically increasing request ids (starting at 1), own cancel/ack state, own quarantine state.
  Two owners therefore never collide on request ids, and cancelling one owner never affects another.
- Helper-side isolation is per pipe connection: each connection has its own `cancel::Registry`, so an id
  from one owner's socket cannot cancel another owner's request (cancel of an unknown id acks `found:false`).
- All owner connections still share the helper's `Pool` (12 workers), per-process gesture `KeyLocks`
  and desktop `GATE` (lanes.rs / shared.rs); nothing in the lane/gate ordering changed.
- Tool entry: `ToolDispatcher.call(name, args, client, {owner, queued, grant, ...hooks})` wraps each call
  in `runWithConnection(owner ?? "client:"+client, ...)`; nested calls restore the outer context.
- Built-in agent: `RunManager.start(...)` wraps execution in `runWithConnection("agent:built-in", ...)`;
  the async-local context carries into `AgentRun.start`, engine steps and `NativeExecutor.op` calls.
- `NativeExecutor.op` (owned by another agent) forwards `{timeoutMs, signal, owner}` to
  `NativeClient.call`; the client accepts all three.

## 3. Cancel + quarantine protocol

### Envelopes

Normal request (unchanged): `{"id": <number>, "op": "<op>", ...args}` on the owner's socket.

Cancel control request (same socket, never queued behind work): `{"id": <fresh id>, "op": "cancel", "target": <original id>}`.

Cancel acknowledgement (written by the pipe reader thread directly):

```json
{"id": <cancel request id>, "ok": true, "cancelled": true, "finished": false, "found": true, "target": <target>}
```

- `found`: target id is a live request on this connection, or one of its last 128 finished requests.
- `cancelled`: target was live and its token is flipped immediately by the reader (a repeated cancel still
  reports `cancelled:true` while the target is live).
- `finished`: target had already completed; `cancelled:false`, `found:true` when remembered.
- Unknown target: `found:false, cancelled:false, finished:false`; the ack is still `ok:true`.

Registry keys are the JSON text of the id (`7` -> `"7"`, `"7"` -> `"\"7\""`), so number and string ids
never collide. Cancelling a target never waits for the target's queue position or execution.

### Helper behaviour

1. Pipe reader registers a token for every normal request before submitting it to the pool.
2. Reader sees `op:"cancel"` -> `Registry::request(target)` flips the atomic flag immediately and writes the
   ack through the existing `Writer`; it does not enter `Inflight` and does not go through the worker pool.
3. Worker pops the job:
   - token already cancelled -> never calls `router.handle`; replies `{ok:false, error:"cancelled: queued request cancelled"}`;
   - otherwise installs the thread-local guard and runs `router.handle`, which returns
     `{ok:false, error:"cancelled: request cancelled"}` at the first failed checkpoint;
   - removes the registry entry when done (entry marked finished and remembered for late cancels).
4. Done callback writes the reply and leaves `Inflight` as before; a connection still closes only after its
   last in-flight reply is written.

### Checkpoint inventory (cooperative cancellation points)

- `Router.handle` entry and before op dispatch; after the exclusive GATE in `focus_session` and `raise`;
  before/after `open`.
- `router_input::input` entry; after `guard_user_busy` (user-idle wait); after the per-process gesture lock
  and GATE acquisition; `input_held` entry; `run_input` entry; `physical_click` entry and after focus setup;
  after `LateVerify.finish` (verification stops sampling early when cancelled).
- Physical click loops between clicks (`mouse.rs`, `send.rs`, `post.rs`); a cancel during `hold_ms` sleeps
  in 20 ms slices and emits the matching button-up before returning `cancelled`.
- Physical/background type: before and between 64-event Unicode chunks (`send::text`), every `WM_CHAR`
  (`post::text`), clipboard paste wait/restore (`keyboard.rs`).
- Drag interpolation steps (`drag.rs` 32-step route, `send::drag` 10 steps, `post::drag` 12 steps); cancel
  mid-drag releases the held mouse button and modifiers before returning the error.
- Wait loops: `guard_user_busy` (900 ms deferral), `press_ready` own-window cover wait (320 ms), app launch
  `wait_for` (12 s), `LateVerify` sampling sleeps, `apps::resolve` exclusive launch gate wait.
- All checkpoints return `Ok`/no-op unless the request's own token is cancelled, so normal results are unchanged.

### JS NativeClient behaviour

1. `call()` picks the owner channel, rejects immediately with `ECANCELED` if `signal` is already aborted
   (nothing is opened or written), and races connection opening with `signal` (`untilAborted`; an abort while
   the helper is launching rejects promptly without writing a request).
2. Sends the request with a fresh per-channel id; pending entry holds resolve/reject/timer/abort listener.
3. On caller `signal` abort or internal timeout: entry is marked `cancelling` and removed from the pending
   map (so late replies for that id are ignored), the timeout timer and abort listener are cleared, and a
   `cancel` control request with a fresh id and `target=<original id>` is written on the same owner socket.
4. Waits up to `cancelGraceMs` (constructor option, default 500 ms) for the cancel ack:
   - `ok:true` ack: original rejects promptly (does not wait for the helper op to finish) with
     `Error.code = "ECANCELED"` (caller abort) or `"ETIMEDOUT"` (internal timeout, message keeps
     `native <op> timed out after <n> ms`), `cancelled: true`, `quarantined: false`. The channel stays
     connected and serves the next call with the next id.
   - missing ack within grace, error reply to cancel, or socket loss: the owner channel is quarantined:
     socket detached, every other pending call on that channel rejected with `ConnectionLost` whose message
     contains `quarantined`, reason remembered in `client.lastQuarantine` (`{owner, reason, at}`) and
     `channel.lastQuarantine` / `channel.quarantined`, and logged as
     `native[<owner>]: channel quarantined: <reason>`. The original call rejects with its `ECANCELED`/
     `ETIMEDOUT` error carrying `cancelled:true` and `quarantined:true`. The next call on that owner sees no
     socket and dials a fresh connection.
5. The quarantined socket's `destroy()` is deferred by one macrotask (`setImmediate`) while the channel is
   already detached and never reused, so a late helper write can drain without EPIPE on the helper side.
6. Helper error replies whose text starts with `cancelled:` reject with `code:"ECANCELED"`, `cancelled:true`.
7. `failChannel` cleans timers/abort listeners of all failed pending calls; `close()` fails all channels
   with `ConnectionLost("native client closed")`.
8. Input operations are never auto-retried by `NativeClient`; `NativeExecutor.op` keeps its pre-existing
   read-only `ConnectionLost` retry for reads. Cancel/timeout errors are not `ConnectionLost`, so even reads
   are not retried after cancellation.

## 4. Interface notes for input-mode / CUA agents

- Call: `await client.call(op, args, { timeoutMs, launch, signal, owner })`. Pass the caller's
  `AbortSignal` as `signal`; omit `owner` to inherit `currentConnectionOwner()` (ALS), or pass an explicit
  owner to target that agent's channel. `NativeExecutor.op` already forwards `timeoutMs`/`signal`/`owner`.
- Successful reply: unchanged `{ ok: true, id, ...fields }`.
- Cancellation error shape: `Error` with `code === "ECANCELED"` (caller abort) or `"ETIMEDOUT"` (timeout),
  `cancelled === true`, `quarantined === true|false`, message `native <op> cancelled` or
  `native <op> timed out after <n> ms`. Helper-side cancelled replies carry `native: "cancelled: ..."`,
  `code: "ECANCELED"`, `cancelled: true`. `isAbortFailure(err, signal)` in `input-guard.js` already treats
  these as aborts: do not fall back to another delivery route or auto-retry the input after cancellation.
- Cancellation is cooperative: a checkpoint-free gesture may still complete or have partially executed
  (e.g. the click was already sent, some text chunks were typed, a drag released mid-path by its guard).
  The rejected call reports cancellation, not "nothing happened". Callers that need a definite desktop
  state should observe again before acting; the helper never retries the op.
- Timeouts automatically send a helper cancel request; callers do not need to send `op:"cancel"` themselves
  (the helper reader still accepts it from same-connection callers).
- A quarantined owner channel affects only that owner; other owners' sockets/lanes continue. The next call
  on the quarantined owner reconnects transparently; in-flight calls on that owner at quarantine time get
  `ConnectionLost` (code `ECONNLOST`, message contains `quarantined`) — input ops must not be retried on
  `ConnectionLost`, reads may be retried once by `NativeExecutor.op`.
- Do not cancel a request id from another owner's socket; the helper registry is per connection and will
  ack `found:false`. Ids are per-owner-channel auto-incrementing; no need to supply ids.
- `cancelGraceMs` is configurable on `new NativeClient({ cancelGraceMs })`; the default 500 ms bounds the
  extra time an abort/timeout takes when the helper cannot acknowledge the cancel.
- `NativeExecutor.reset()` works under any owner context (guard checks all connected channels). If you add
  code that checks `client.connected`, remember it follows the ambient owner inside `runWithConnection` and
  the legacy default channel outside it; inspect `client.channel(owner).connected` for a specific owner.

## 5. Tests and evidence

New tests:

- `test/native-cancel.test.js` (fake helper over real local sockets/pipes):
  - owners get separate sockets and per-owner ids; explicit owner overrides ambient context; default owner
    is its own channel (`runWithConnection` from `connection-context.js`);
  - abort sends `{op:"cancel", target:<id>}` with a fresh id, original rejects `ECANCELED` promptly,
    ack handled, late reply ignored, next call reuses the same socket with the next id;
  - missing cancel ack waits the grace, quarantines the channel (`quarantined:true` on the original error,
    other pending calls get `ConnectionLost` containing `quarantined`, `lastQuarantine` recorded and logged),
    next call reconnects on a fresh socket and the channel is usable again;
  - internal timeout sends cancel for the timed-out id and rejects `ETIMEDOUT` (`cancelled:true`);
  - already-aborted signal writes nothing and opens no connection; abort while the helper launch is pending
    rejects `ECANCELED` promptly without a request.
- `test/native-cancel-wiring.test.js`: `ToolDispatcher.call` runs engine work (and discovery) under
  `owner ?? "client:"+client`; `RunManager.start` runs under `agent:built-in` and restores caller context;
  `lifecycleOps.reset` under `agent:a` reaches the helper on that owner's channel with id 2 while the
  default channel was never opened.

Commands run (Windows, Node 20+, `CARGO_NET_OFFLINE=true`):

- `node --test test/native-client.test.js test/native-fresh.test.js test/native-executor.test.js
  test/native-concurrent.test.js test/native-backend.test.js test/native-cancel.test.js
  test/native-cancel-wiring.test.js test/native-apps.test.js test/native-bg-input.test.js`
  -> 48 tests, 48 pass, 0 fail.
- `node --test test/tool-dispatcher.test.js test/agent.test.js test/delegate.test.js test/continuation.test.js`
  -> 37 tests, 37 pass, 0 fail.
- `cargo test --manifest-path native-win/Cargo.toml --target-dir %TEMP%\codeskydive-protocol-target`
  -> 103 passed, 0 failed, including `win::cancel::tests::*` (registry cancel/finish, nested guards and
  checkpoints, queued JobCtx cancel-before-start, cancel ack shape, numeric/string id keys) and the
  unchanged `lanes::tests::*`.
- `node test/run.js` (full unit suite) -> 1263 tests total, 1256 pass, 0 fail (the rest skipped/todo).

Existing `test/native-client.test.js` and `test/native-fresh.test.js` needed no edits and still pass.

## 6. Residual gaps / notes

- Cancellation is cooperative at checkpoints. A blocking Win32/UIA/OCR/capture/shell call cannot be
  interrupted mid-call; the cancel ack is still immediate, the helper finishes that blocking call and the
  late reply is ignored by the client.
- A cancelled request may already have performed part of its gesture (see interface notes); there is no
  rollback/undo. `reset` at request end still runs through `ActionScheduler`'s `finally`.
- `apps.rs` launch waits are cancelable between polls (100 ms) and focus is restored best-effort; the
  `open` op's internal `launch::open_app` 3 s wait (launch.rs, owned elsewhere) is not checkpointed, nor is
  `launch::shell_execute` itself.
- Registry finished-id memory is bounded (128 per connection); a cancel arriving after eviction reports
  `found:false, finished:false`.
- The macOS Swift helper does not implement `op:"cancel"` yet. Against such a helper the cancel control
  line gets an error reply, which the JS client treats as a failed ack: the owner's channel is quarantined
  and reconnects on the next call (the existing timeout test exercises this path against a fake helper).
- Quarantine records/logs are in-memory only (`lastQuarantine`, `channel.lastQuarantine`/`quarantined`, log
  line); no persistent audit or CLI surface was added.
- `NativeClient.connected` (legacy getter) follows the ambient owner and the default channel outside any
  context; code that needs another owner's state should use `client.channel(owner).connected`.
- The `call`/`dispatch` split in `ToolDispatcher` is internal; public `call(name, args, client, options)` is
  unchanged in arguments and result format.
