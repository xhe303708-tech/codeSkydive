# Orca over MCP (plugin)

Status: verified end to end on 2026-12-16 with Orca 1.4.312. A Codex agent started by `orca agent launch`
called `observe` on Finder through the plugin; Codex's own config had no `codeskydive` entry
(service log: `codex-mcp-client observe Finder ok=true 109ms`).

| Item | Value |
|---|---|
| Client | [Orca](https://orca.dev), for every agent it launches (Claude Code, Codex and others) |
| Plugin | Community catalog plugin, key `mars-crm-agent.codeskydive` |
| Transport | Streamable HTTP, `http://127.0.0.1:18790/mcp` (`contributes.mcpServers`) |
| Execution | `declarative`: the plugin runs no code of its own |

## Setup

1. Ensure the codeSkydive service is healthy: `curl -s http://127.0.0.1:18790/health`.
2. In Orca, open Settings → Plugins, find **codeSkydive** in the community catalog and install it.
3. In Settings → MCP servers → From plugins, choose the agents and workspaces `codeskydive` is on for.
   `orca mcp list` shows it as `codeskydive  http`.

## Notes

- Orca offers plugin MCP servers to every agent it launches unless you turn agents off for it. If an agent
  already has `codeskydive` in its own config, turn that agent off for the plugin server to avoid two entries.
- The plugin is distributed only through Orca's community catalog.
