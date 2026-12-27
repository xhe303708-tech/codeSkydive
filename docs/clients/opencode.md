# OpenCode over MCP

Status: verified end to end on 2026-12-16 over Streamable HTTP (`http://127.0.0.1:18790/mcp`), with OpenCode 1.19.6
(`opencode/deepseek-v4.1-flash-free`) driving Calculator.

| Item | Value |
|---|---|
| Client | OpenCode `opencode-ai` 1.19.6 (npm), [anomalyco/opencode](https://github.com/anomalyco/opencode) (formerly `sst/opencode`) |
| MCP client | Built-in Streamable HTTP client (reports `clientInfo` `opencode/1.19.6`) |
| Transport | Streamable HTTP (`"type": "remote"`) |
| Config file | `~/.config/opencode/opencode.json` (global) or `./opencode.json` (per-project) |
| Tools seen | 2, as `codeskydive_observe` and `codeskydive_act` |
| Modes checked | `opencode mcp list` (connects and lists tools) and `opencode run --auto --format json` (full Calculator run) |

## Setup

1. Ensure the codeSkydive service is healthy: `curl -s http://127.0.0.1:18790/health`.
2. Install OpenCode: `npm install -g opencode-ai`.
3. Add `codeskydive` under `mcp.servers` in `~/.config/opencode/opencode.json` (if the file already exists, merge
   into `mcp.servers` rather than overwriting it):

   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "mcp": {
       "servers": {
         "codeskydive": {
           "type": "remote",
           "url": "http://127.0.0.1:18790/mcp",
           "oauth": false,
           "timeout": {
             "execution": 120000
           }
         }
       }
     }
   }
   ```

   `oauth: false` disables OAuth auto-detection for the local unauthenticated endpoint, and `timeout.execution`
   raises the execution timeout so an `act` plan with waits can complete. (The older flat `mcp.<name>` form is
   deprecated in OpenCode's schema; `mcp.servers.<name>` is preferred.)

   When `CODESKYDIVE_TOKEN` is set, add a `headers` block under `codeskydive`:

   ```json
           "headers": {
             "Authorization": "Bearer {env:CODESKYDIVE_TOKEN}"
           }
   ```
4. Check the connection:

   ```sh
   opencode mcp list
   ```

   Expected output: `✓ codeskydive connected` with `http://127.0.0.1:18790/mcp`.

### Model

OpenCode includes free models under the built-in `opencode/` provider (run `opencode models` to list them) that work
without configuring an external API key. The verification run used `opencode/deepseek-v4.1-flash-free`. Any other
provider configured via `opencode providers` or `opencode.json` works the same way.

## As the command-bar decider

OpenCode can also decide the command bar's voice/typed tasks, instead of only being a client the user talks to:

- **Windows Settings > Model > OpenCode CLI**: the card detects the installed OpenCode CLI (or offers
  `Install OpenCode CLI`, which runs `npm install -g opencode-ai`), and `Use OpenCode CLI` saves
  `agent.decider=opencode`. The service (or a restart with `codeskydive opencode`) then runs the decider.
- `codeskydive opencode [-- <opencode args>]`: the standalone launcher. It holds the channel stream, writes
  `<state dir>/opencode/opencode.json` (custom `codeskydive-decider` agent, the shared system prompt and
  server instructions, and permission only for `codeskydive_*` MCP tools), and runs one
  `opencode run --format json --auto` prompt per task/correction with `--session` keeping the thread.
- The session's MCP server is the tools-only channel bridge (`codeskydive channel --tools-only`), named
  `codeskydive` in that generated config. The launcher starts/stops with `agent.decider`, and an empty
  `agent.opencodeModel` leaves OpenCode's own default model in charge.
- **Failures end the task instead of hanging**: `opencode run --format json --print-logs` is watched for
  error events and fatal stderr lines (and has a 5 minute safety timeout). On an OpenCode API/model error
  the child is terminated and the launcher sends `reply(done: false)` with the reason, so the command bar
  leaves “planning” and shows the failure. The OpenCode free tier has a usage limit (`Free usage limit
  reached`); the message tells the user to pick another free model or log in/subscribe. A model that
  disappeared from the catalog shows the provider's model-not-found error the same way.

## Verify

```sh
codeskydive trust allow com.apple.calculator
open -g -a Calculator
opencode run -m opencode/deepseek-v4.1-flash-free --auto --format json \
  "Use the codeskydive MCP tools (observe and act) on the app Calculator: clear it, compute 12 * 34 + 5, wait until the display shows the result, then tell me the number on the display. Do not use bash or shell commands."
codeskydive trust revoke com.apple.calculator
```

Verified result:

| Model | Task | Tool calls | Wall time | Result |
|---|---|---|---|---|
| `opencode/deepseek-v4.1-flash-free` | 12 × 34 + 5 | `codeskydive_observe`, then `codeskydive_act` (`locate_click` "All Clear button", then `type: "12*34+5="` with `until: {ax_contains: "413"}`) | 41 s | `413`; independent `observe` readback showed `Last Expression: 12 × 34 + 5` and `Edit field: 413` |

Service log (`~/.local/state/openskydive/codeskydive.log`):

```text
2026-12-15T17:23:56.692Z 14227 mcp initialize from 127.0.0.1 ua=opencode/1.19.6 client=opencode/1.19.6
2026-12-15T17:23:56.695Z 14227 mcp notifications/initialized from 127.0.0.1 ua=opencode/1.19.6
2026-12-15T17:23:56.697Z 14227 mcp tools/list from 127.0.0.1 ua=opencode/1.19.6
2026-12-15T17:23:59.294Z 14227 mcp tools/call:observe from 127.0.0.1 ua=opencode/1.19.6
2026-12-15T17:23:59.385Z 14227 opencode observe Calculator ok=true 90ms
2026-12-15T17:24:19.237Z 14227 mcp tools/call:act from 127.0.0.1 ua=opencode/1.19.6
2026-12-15T17:24:20.454Z 14227 opencode act Calculator ok=true 1217ms
2026-12-15T17:24:31.808Z 14227 mcp tools/call:act from 127.0.0.1 ua=opencode/1.19.6
2026-12-15T17:24:32.296Z 14227 opencode act Calculator ok=true 487ms
```

## Known limits

- **Per-app trust.** Allow the target app (`codeskydive trust allow <bundle-id>`) before starting a run, and revoke
  it afterward if you do not want persistent approval.
- **Headless tool approval.** `opencode run` needs `--auto` to execute MCP tool calls without an interactive prompt.
  In the interactive TUI (`opencode`), approve tool calls normally.
- **Prompting.** Name the `codeskydive` tools and tell OpenCode not to use bash or shell commands, because it is a
  coding agent with a shell tool and may otherwise script the task instead of driving the UI.
- **Post-call cancel notice.** OpenCode 1.19.6 sends `notifications/cancelled` right after a completed MCP tool
  response; the codeSkydive service ignores it with no effect on execution or executor reset.
