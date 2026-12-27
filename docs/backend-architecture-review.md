# Backend architecture review — codeSkydive 0.1.43

Date: 2026-12-24. Scope: the local Node service (`src/`, `bin/`), not the desktop shells. Snapshot:
238 JavaScript files and 23,987 lines under `src/`, 172 test files, 1,010 tests (1,003 pass, 7 skipped,
0 fail), `npm test` about 7.5–8 s.

## Verdict

It is a serious, test-heavy codebase; calling it "garbage" would be inaccurate. It is also not
"simple". The service is a **modular monolith around one shared Runtime**: a good fit for a
single-user, single-host computer-use daemon, but with too much logic parked in a few 300-line
orchestrators and a service-locator style dependency object (`rt`) threaded through the agent tree.

Keep the architecture, but harden the boundaries. Do **not** rewrite it as microservices, and do not
move it to a web framework just for fashion.

## Evidence: what is strong

- A deliberately small dependency surface: at review time the only runtime npm dependency was the
  MCP SDK (`package.json`); phase 5 adds `better-sqlite3` for the state database.
- Real concurrency design: per-app lanes and a host-wide foreground desk are explicit
  (`src/lanes.js`, `src/desk.js`, `Runtime.run` in `src/tools.js:126`). Releases are idempotent
  and requests reset the executor in `finally` (`src/tools.js:138-141`).
- Clear protocol boundary: one intent (`observe`/`act`) per call, local waits, MCP HTTP and stdio
  share the same `Runtime.call` (`src/tools.js:181`).
- Security boundary: loopback Host check, loopback Origin check, optional bearer/client tokens and
  per-client grants (`src/http.js`, `src/tokens.js`).
- Very high unit-test volume for a project this size, with good use of fake executors and temp
  dirs. Only two import cycles were found by a static scan:
  `sheetwrite.js ↔ sheeticon.js` and `agent/weblink.js ↔ agent/webcheck.js`.
- Platform isolation is honest: native executors are separate Rust/Swift helpers, the voice worker is
  its own child process, and the desktop supervisors are thin.

## Evidence: what is wrong / risky (highest value first)

| Priority | Problem | Evidence | Why it matters |
|---|---|---|---|
| P1 | `Runtime` is a service locator / god object | `src/tools.js:89-208`: config, logger, executor, engine, lanes, desk, screens, owners, points, grants, width cache, tool dispatch, output mode are all fields of one object; 72 files under `src/agent/` receive it as `rt` | Hidden dependencies make changes hard to reason about and force every test to construct a large fake runtime |
| P1 | Transport and policy are mixed | `src/tools.js` contains the six MCP tool definitions, schema strings, lane selection, grant checks, browser policy, output formatting and execution; `src/http.js:80-188` builds the runtime, starts runs/voice/tracing, implements auth and every route in one function | A change to one policy or one route can break unrelated things; boundary contracts are implicit |
| P1 | No runtime request validation on most JSON routes and no body-size ceiling | `for await (const c of req) chunks.push(c)` without a limit in `src/http.js:138`, `src/agent/http.js:47`, `src/point/http.js:12`, `src/voice/routes.js:25`; handwritten JSON in, no validated schema | A local process can make the service allocate unbounded memory; malformed payloads only fail deep inside feature code |
| P1 | State is spread across unrelated JSON files with different guarantees | `config.json`, `%LOCALAPPDATA%\codeSkydive\{install.json, app-settings.json, codeskydive.log, agent-memory.json, usage-*.jsonl, voice/*}` | No schema version, no single transaction, hard to recover or migrate; this is also where the recent Low-integrity/permission failures surfaced |
| P1 | The geek-only refactor is half finished | `src/http.js:83` sets `rt.account = null`, yet `src/agent/planner-pick.js:14`, `src/status.js:8`, `src/agent/runs.js:19`, `src/agent/fallback.js`, `src/agent/settings.js` still import account helpers; the old `src/account/` tree remains | Dead branches and impossible states leak into new code. Either remove the account tree completely or make it an explicit optional module |
| P2 | Orchestrators are at or beyond the 300-line cap | `src/tools.js`, `src/agent/runs.js`, `src/agent/loop.js`, `src/agent/chat.js`, `src/agent/delegate.js`, `src/executor/native.js` are all 296–300 lines | The cap forces related logic into more files but does not split responsibilities; flow is hard to follow |
| P2 | Plain JavaScript, no type checker or linter config | `package.json` has no `devDependencies`; no `tsconfig`/`eslint`/`biome` file; object shapes (`plan`, `step`, tool args) live in comments and tests | Type errors become runtime failures, and refactors are expensive in a 24k-line codebase |
| P2 | Error/observability contract is per-file | each route module rolls its own `try/catch` and status JSON; logging is an injected `log` function that can silently drop writes (by design in `src/logfile.js:67-70`); no rotation, levels or structured fields; the service logged `lifecycle: event dropped` on startup after the account removal | Failures are found late; logs are not machine-readable; a broken log path hides diagnostics |
| P3 | Two dependency cycles and a global provider hook | `src/relay/chain.js` has `setProviderSource` called from the `Runtime` constructor (`src/tools.js:95`) | Fine today, but it is shared mutable state and couples the runtime to fallback resolution ordering |

## Target architecture (best pragmatic fit for this product)

**Modular monolith + ports and adapters + sidecar processes** — not microservices.

```
MCP/stdio   HTTP/SSE   CLI
    \          |        /
     adapters/transport   (validate, authorize, map errors; no business rules)
              |
        application services
        RunService | ExecuteService | VoiceModelService | TokenService | HealthService
              |
     domain: Plan, Step, ActionResult, Policy, Verification (pure, no fs/no sockets)
              |
     ports: ExecutorPort, VisionPort, BrainPort, StorePort, Clock, EventSink
              |
  adapters/infra: native clients, CDP, provider HTTP, SQLite, filesystem, pino logger
```

Rules:

1. The composition root is the only place that constructs objects. Pass dependencies explicitly;
   stop threading `rt` into 72 files.
2. Transport returns use-case results; validation happens at the admission edge. Use one schema
   library for MCP input/output and HTTP JSON (Zod, or Ajv with the existing JSON Schemas if
   keeping dependencies minimal).
3. Keep the existing `Lanes`/`Desk` as an explicit `ActionScheduler` dependency with job states
   (`queued/running/cancelled`), not as fields hidden on `Runtime`.
4. Persist indexed/runtime state (runs, tokens, usage, settings, voice installation records) in one
   SQLite database with migrations and one writer (WAL). Keep read-only model files and logs out of it.
5. Add hard limits at the boundary: JSON body size, step count, string length, timeouts; return one
   typed error shape to both MCP and HTTP.
6. Keep the native helper and voice worker as separate processes (needed for OS isolation and
   crash containment). Define their protocols once, in a shared contract module, and test them as
   adapters.
7. Observability: pino-style structured logs with levels, rotation and `runId`/`requestId`, plus
   the existing trace files. Never swallow log-write errors silently.
8. TypeScript strict for new/changed modules, with `checkJs` on the legacy tree first. Introduce
   ESLint/Biome and an import-boundary check (the two cycles above become CI failures).

## Migration plan (low-risk, incremental)

| Step | Change | Acceptance |
|---|---|---|
| 0 | Enter the state above in the repository; freeze feature work briefly | review is visible to the team |
| 1 | Request limits + shared JSON reader + typed error mapping; add tests for 413/400/unsupported media | one helper used by every route, no unbounded `chunks.push` |
| 2 | Introduce explicit service objects beside `Runtime` (`RunService`, `ToolService`, `AppRegistry`) and a composition root (`src/app.js`); leave `Runtime` as a thin facade during the move | new modules take constructor deps, old tests still green |
| 3 | Remove the account dead tree (or make it an explicit optional package) and fix the remaining imports; delete the impossible `account = null` branches | `rg 'account/' src` is empty or reaches one optional module |
| 4 | Split `src/tools.js` into schema/policy/orchestration modules and `agent/runs.js` into lifecycle + turn executor + memory; no file >300 lines | same test suite green; no import cycles |
| 5 | Add SQLite state store with migrations, then move tokens/usage/run history; export old JSON once | exported + reimported state round-trips; restart test passes |
| 6 | Structured logging and typed boundaries; CI: `npm test`, `tsc --noEmit`, boundary lint, Windows build | CI gates on all four |

## What not to do

- Do not split this into services/queues/Redis. It is one user, one machine, one daemon.
- Do not rewrite in another language for the front end of the daemon. The Rust/Swift helpers already
  isolate the OS-specific code; the orchestration is fine on Node.
- Do not chase "latest stack" (NestJS, Next.js, etc.) before the boundaries above exist. Fastify or
  Hono is reasonable only when it replaces the hand-written routing and centralizes validation;
  the SDK's `StreamableHTTPServerTransport` can still use the Node `req`/`res` in a custom route.
- Do not keep "account = null" as a permanent compatibility layer. Half-removed features are the
  most expensive kind of legacy.
