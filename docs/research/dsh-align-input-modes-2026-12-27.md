# DSH-align: independent background / system input modes (2026-12-27)

## Summary

This lane separates two input capabilities that earlier code blended together:

- **Background input** — UIA/AX/CDP/PostMessage delivery that should not move the user's pointer
  or steal focus.
- **System input** — physical SendInput/CGEvent mouse or keyboard, usually with foreground/focus
  control.

The executor now enforces an input-mode policy (`auto` | `background` | `system`) and asks for a
real approval before any system input is dispatched. A run-scoped authorizer is supplied through
`AsyncLocalStorage` by `RunToolbox` and backed by the existing permission broker; direct/MCP
callers without an authorizer fall back to the persisted `systemInput` policy setting.

Existing callers stay source-compatible: `NativeExecutor.click/type/key/drag/scroll` keep their
old positional arguments and accept the new options as trailing arguments.

## Modules

| File | Role |
|---|---|
| `src/executor/input-policy.js` | Tolerant read, validation, atomic write, env overrides and defaults for `<stateDir>/input-policy.json` |
| `src/executor/input-context.js` | `runWithInputContext({ authorize, signal }, fn)`, `currentInputContext()`, `authorizeSystemInput()`, policy fallback |
| `src/executor/input-guard.js` | Existing idle guard (`physicalAllowed`) plus mode resolution, authorization (`ensureSystemInput`), error constructors and binding fields |
| `src/executor/native.js` | `op()` cancellation/owner options; `opBackground`, `inputWithPhysicalFirst`, `type`, `key`, `strokes` mode logic |
| `src/executor/native/click-ops.js` | Mode-aware `clickCall` / `dragCall` / `scrollCall`; binding overrides for explicit windows/pids |
| `src/engine.js` | Forwards `signal` and `input`/`mode`/`useSystemInput` hooks to click/type/key/drag/scroll and wraps key/strokes in an input context |
| `src/agent/run-tools.js` | Opens the per-branch input context, asks the broker for `system_input`, caches the grant per toolbox, passes `signal` in click-mark clicks |
| `src/agent/permission-policy.js` | Classifies `kind:"system_input"` as high risk / critical; protected floor unchanged |
| `src/agent/permission-http.js` | `GET/POST /agent/input-policy` (mounted through `agent/http.js`) |
| `src/agent/http.js` | Routes `GET /agent/input-policy` before the POST-only 405 check |

All created/edited files stay at or below the 300-line limit.

## Policy file, defaults and environment

`<stateDir>/input-policy.json`:

```json
{ "mode": "auto", "systemInput": "ask", "updatedAt": 0 }
```

- `stateDir` precedence: injected `stateDir` → `CODESKYDIVE_PERMISSION_STATE_DIR` (legacy
  `OPENSKYDIVE_PERMISSION_STATE_DIR`) → `platform.stateDir()`.
- `mode`: `"auto"` (default) | `"background"` | `"system"`. Aliases such as `bg`, `backgroundInput`,
  `physical`, `systemInput` normalize tolerantly; per-call validation rejects unknown values.
- `systemInput`: `"ask"` (default) | `"allow"` | `"deny"`.
- Environment overrides (highest precedence, invalid values ignored): `CODESKYDIVE_INPUT_MODE`,
  `CODESKYDIVE_SYSTEM_INPUT`; legacy `OPENSKYDIVE_*` prefixes are also read.
- Reads are tolerant of missing/corrupt files and re-read on every call (no stale mtime cache).
  Writes merge partial patches (`{mode}`, `{systemInput}`, or both) into the current file and
  replace it atomically via `<file>.tmp.<pid>.<ts>` + rename with mode `0600`.
- Exports: named `getInputPolicy`/`get`, `readInputPolicy`/`read`, `setInputPolicy`/`set`,
  `normalize`/`normalizeInputPolicy`, `normalizeMode`, `normalizeSystemInput`,
  `readInputPolicyFile`, `inputPolicyFilePath`, `INPUT_MODES`, `SYSTEM_INPUT_MODES`,
  `DEFAULT_INPUT_POLICY`.

Invalid writes throw an `Error` with `.status = 400`; the HTTP layer maps them to `400` with
`{ ok: false, error, valid }`.

## HTTP endpoints

Mounted by `permissionHttpRoute` and reached through `agentRoute`:

- `GET /agent/input-policy` → `{ ok: true, mode, systemInput }` (effective policy, env wins).
- `POST /agent/input-policy` with `{ mode? , systemInput? }` → `{ ok: true, mode, systemInput }`
  after validating and persisting; invalid or empty patches return `400`.

The existing `/agent/permission*` routes are unchanged.

## Modes and per-operation behavior

Per-call override: `opts.input` or `opts.mode` (`"background"` | `"auto"` | `"system"`),
`opts.useSystemInput === true` (system), and `opts.route === "physical"` (system). Explicit modes
override the policy; an enclosing input context (`Engine` key/strokes) is consulted before the
policy; the persisted env/file policy comes last.

| Mode | click | drag / scroll | type / key |
|---|---|---|---|
| `background` | CDP first, then helper `route:"background"`. `needs-focus` fails with `system-input-required`; never calls `idle_state`, `route:"auto"` or physical. | CDP first, then helper background route; `needs-focus` fails with `system-input-required`. | CDP first (background is allowed), then helper `route:"background"`. Never probes `idle_state` or tries physical; `needs-focus` fails with `system-input-required`. |
| `system` | Skips CDP; authorization first; helper `route:"physical"`. Denial throws before any dispatch. | Skips CDP; authorization first; helper `route:"physical"`. | Skips CDP; authorization first; helper physical route (`route:"physical"`); failures propagate, no background fallback. |
| `auto` (default) | CDP first; helper background route first. On `needs-focus`: idle guard (`physicalAllowed`) → authorization → helper `route:"auto"` retry. Busy user defers without asking; denial throws `input-denied` and never sends the auto route. | CDP first; `opBackground` tries the background route; `needs-focus` → idle guard → authorization → system retry. | If the user is idle: authorize, then physical-first typing/key. Denied authorization falls back to pure background delivery; if the physical attempt fails (non-abort), also falls back to background. Busy user goes straight to background with no prompt. |

Legacy escape hatches `CODESKYDIVE_LEGACY_FOCUS=1`, `CODESKYDIVE_BG_INPUT=0` and
`CODESKYDIVE_ALLOW_STEAL=1` keep their old physical-first behavior when no explicit per-call mode
and no non-`auto` persisted policy override them; they also allow system input without an
authorizer. `CODESKYDIVE_LEGACY_FOCUS=1` still restores `focusSession` in `RunToolbox`.

Helper `route` fields are only set where they carry meaning: click/drag/type/key interpret
non-background routes as physical on Windows; scroll has no physical route in the current helper and
is inherently background/UIA there. macOS helper routes for click/type/key/drag/scroll ignore the
`route` field (the fields are harmless), so platform-level background-only delivery beyond the
existing helper behavior is a helper-side follow-up.

## Authorization boundary

`NativeExecutor` asks for authorization only when system input would actually be used:

1. `input-context.authorizeSystemInput(request)` resolves the current context.
2. If the context has `authorize(request)`, it is awaited with
   `{ app, op, mode, reason }`. Approval is `true` or `{ allow: true }`; anything else is a denial
   with `.reason`.
3. Without an authorizer: allow when the effective policy has `systemInput === "allow"` or a
   legacy env above is set; otherwise deny. `ask` explains that an approval or
   `systemInput=allow` is needed.

Failure modes:

- System input needed but not authorized → `Error` with `code:"input-denied"`,
  `name:"InputDeniedError"` and a message containing both `input-denied` and
  `system-input-required`.
- Background-only ran into `needs-focus` → `Error` with `code:"system-input-required"`,
  `name:"SystemInputRequiredError"` and `system-input-required` in the message.
- Abort/cancel (`signal.aborted`, helper `ECANCELED`, or "aborted/cancelled/canceled" messages) is
  never converted into a denial or a background fallback: the abort error propagates.

### RunToolbox and the broker

`RunToolbox.exec` wraps input-sending branches (`plan`, `clickMarkCall`, `native` tools, `openWeb`,
`openAppCall`) in `runWithInputContext({ signal, authorize }, fn)`. The authorizer calls:

```js
this.broker.request({
  kind: "system_input",
  app: req.app,
  description: "Allow system mouse/keyboard and foreground control for this run?",
  label: req.reason,
}, { runId: this.run.id, signal })
```

A granted result sets `toolbox.systemInputGranted = true` and later system-input requests in the
same `RunToolbox` return `{ allow: true }` without calling the broker again. Denials are not
cached as grants. Broker session grants (`scope: "session"`) also cover fresh toolboxes for the
same run id.

`permission-policy.js` classifies `kind:"system_input"` as high risk (and `criticalPoint` true), so
existing approval cards render it and:

- `allow-all` execution permission auto-allows it;
- `ask-risky` and `always-ask` prompt through the broker;
- protected apps/password targets still hit the non-bypassable floor (no prompt, deny even in
  `allow-all` and with a session category grant).

No background success asks the broker: auto clicks/drags authorize only after the background route
reports `needs-focus` and the idle guard says physical input could run; typing/keys authorize only
when the user is idle and physical delivery is about to be attempted.

## Cancellation and signal plumbing

- `Engine.act` builds `{ ...inputHooks(hooks), signal }` and forwards it to click opts, type/key,
  drag opts and scroll opts; `typeText(app, text, signal, input)` passes `signal`/`input` with every
  chunk. Key presses and strokes run inside `runWithInputContext({ signal }, ...)` because
  `pressKey`/`strokes` do not carry an options argument.
- `RunToolbox.clickMarkCall` includes `signal` in the executor click options.
- `NativeExecutor.op(op, args, timeoutOrOpts, extra)` accepts either a timeout number or call
  options `{ timeoutMs, signal, owner }`. It forwards `signal` (explicit or from the current input
  context) to `NativeClient.call`, which cancels the in-flight helper request and rejects with
  `code:"ECANCELED"`. Per-agent connection owners come from `connection-context.js` when non-default.
- The `idle_state` probe also receives the signal; aborts propagate instead of failing open.

### Executor signatures

- `click(app, target, opts = {})`
- `drag(app, from, to, opts = {})`
- `scroll(app, target, direction = "down", pages = 1, opts = {})`
- `type(app, text, opts = {})`
- `key(app, key, repeat, opts = {})`; `key(app, key, { ...opts })` is also accepted (`repeat = 1`)

Common opts: `signal`, `input`, `mode`, `useSystemInput`, `route`.

Binding fields: click/drag/scroll keep `token`/`tokenId`/`captureId`/`size` lookup and now also
forward an explicit `window` (id or `{id|hwnd|window}`), `pid`, and `opId`; `captureId` is sent as
`capture_id`. `type`/`key` forward `window`, `pid`, normalized `size`, `captureId` →
`capture_id`, and `opId`.

## Tests

New deterministic tests (no helper process, no live desktop input, temp policy dirs):

- `test/input-modes-policy.test.js` — defaults, tolerant normalization, atomic file merge and
  validation, env overrides, HTTP GET/POST, `system_input` risk classification and protected
  floor, broker ask/allow-all/session-grant behavior.
- `test/input-modes-executor.test.js` — background mode never falls back and reports
  `system-input-required`; auto needs-focus fallback authorizes once and proceeds; denial never
  sends the auto route; busy user never triggers a prompt; policy without authorizer; legacy env;
  explicit system authorizes before dispatch and skips CDP; physical-first typing asks and falls
  back to background when denied; explicit system failure/denial never falls back; per-call
  overrides; binding fields.
- `test/input-modes-signal.test.js` — signal forwarded for click/type/key/drag/scroll and
  `Engine.act`/`typeText`; `ECANCELED` and authorization aborts propagate without fallback; key
  repeat + bindings.
- `test/input-modes-agent.test.js` — `RunToolbox` asks the broker with `kind:"system_input"` and
  the exact description, caches the grant, reuses session grants across toolboxes, honors run
  abort, forwards `signal` in `clickMarkCall`, and never prompts for protected apps.

Existing tests updated for the intentional boundary change (explicit grants where they test the
physical fallback; background-first click route expectations):

- `test/qa-perf-click-retry.test.js`
- `test/native-backend.test.js`
- `test/native-bg-input.test.js`
- `test/click-native-binding.test.js`
- `test/native-executor.test.js`
- `test/win-native-bridge.test.js`

Validation: `node test/run.js` (full unit suite).

## Residual risks and follow-ups

- Live desktop approval UX (HUD card rendering) was not exercised here; only the broker contract
  and preview fields are covered by unit tests. The HUD already renders broker previews with
  `actionKind`, `label`, `description`, `risk`, `app`, and `run_id`.
- macOS helper input routes ignore `route` for most ops (background-only delivery on macOS relies
  on the helper's existing post-to-pid behavior); Windows scroll has no physical route and is
  inherently UIA/background. True physical scroll on Windows would need helper/Rust work.
- The helper-level `cancel` control and per-owner connections are owned by the protocol lane; this
  lane only forwards `signal`/`owner` through `NativeClient.call` and never swallows `ECANCELED`.
- `permission-http` returns the effective policy after POST (so a set env override can mask the
  stored value until the env var is removed).
- Typing/keys in `auto` still prompt on first idle use even when background delivery might have
  worked, because physical-first delivery is deliberately preserved; denial falls back to
  background without a prompt (the denial is not cached, only grants are).
- Task runs with their own `r.gate` still use the broker for `system_input` approval; a task UI
  that does not surface broker cards will time out the request and deny system input (background
  fallback still applies for typing).
