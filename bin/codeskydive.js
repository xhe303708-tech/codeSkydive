#!/usr/bin/env node
// codeskydive CLI
//   codeskydive serve [--port 18790]   run the app service (MCP over HTTP for every agent)
//   codeskydive mcp                   stdio MCP server (for agents without HTTP MCP support); a client
//                                     of the service while it runs, so all agents share its queue
//   codeskydive restart [--port 18790] restart the service (the codeSkydive app starts it again) and wait;
//                                     waits first for a live test in the queue to finish
//   codeskydive queue [--app <bundle id>]... [-- <command>]
//                                     show the live-test queue, or run a command holding it; --app
//                                     approves and starts that app for the run, revoked on exit
//   codeskydive doctor                check the executor and the vision provider
//   codeskydive claude [-- <args>]    start the Claude Code session that decides the command bar's
//                                     tasks (a channel session; extra args go to claude)
//   codeskydive claude --args         write its config and print only its claude flags
//   codeskydive antigravity [-- <args>] the same decider on Antigravity (agy): one stream-json session
//                                     fed from the channel (src/channel/antigravity.js)
//   codeskydive opencode [-- <args>]  the same decider on OpenCode CLI: one run per channel turn
//                                     (src/channel/opencode.js)
//   codeskydive channel               the stdio channel bridge that session runs (src/channel/bridge.js)
//   codeskydive jianying schedule|plan|rebuild <schedule.json | draft>
//                                     rebuild a 剪映 timeline from a schedule with several cursors,
//                                     then check every clip to the frame (docs/jianying.md)
//   codeskydive trust allow|revoke <bundle id | App.app> | list
//                                     manage the apps the executor may control (approved
//                                     automatically when a task names one; high-risk apps never)
//   codeskydive token create|list|grant|revoke-app|revoke ...
//                                     manage per-client MCP tokens and their app grants
//                                     (docs/client-tokens.md)
//   codeskydive state export [file] | import <file>
//                                     back up the SQLite state (tokens, run history, thread, usage
//                                     records) or replace it from such an export (docs/state.md)
//   codeskydive traces [show <run id> | path] [--limit 20] [--json]
//                                     local run traces: newest runs, one run's events, or the folder
//                                     (docs/run-traces.md)
import "../src/env-compat-init.js";
import { loadConfig } from "../src/config.js";

const [cmd = "help", ...rest] = process.argv.slice(2);
const flag = (name, dflt) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : dflt; };

if (cmd === "serve") {
  const { serve } = await import("../src/http.js");
  serve({ port: Number(flag("port", process.env.CODESKYDIVE_PORT || 18790)) });
} else if (cmd === "mcp") {
  const { runStdio } = await import("../src/stdio.js");
  const port = process.env.CODESKYDIVE_PORT || 18790;
  const s = await runStdio({ base: `http://127.0.0.1:${port}`, log: (m) => process.stderr.write(`codeskydive mcp: ${m}\n`) });
  const stop = async () => { await s.stop(); process.exit(0); };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, stop);
  process.stdin.on("close", stop);
} else if (cmd === "restart") {
  const { restart } = await import("../src/restart.js");
  const { enterLiveQueue } = await import("../src/live-queue.js");
  await enterLiveQueue("codeskydive restart");
  process.exitCode = await restart(Number(flag("port", process.env.CODESKYDIVE_PORT || 18790)));
} else if (cmd === "channel") {
  const { runBridge } = await import("../src/channel/bridge.js");
  const port = process.env.CODESKYDIVE_PORT || 18790;
  await runBridge({ base: `http://127.0.0.1:${port}`, attach: !rest.includes("--tools-only"), log: (m) => process.stderr.write(`codeskydive channel: ${m}\n`) });
} else if (cmd === "claude") {
  const { launchClaude, printArgs } = await import("../src/channel/launch.js");
  if (rest[0] === "--args") {
    const extra = rest[1] === "--" ? rest.slice(2) : rest.slice(1);
    process.exitCode = printArgs(extra);
  } else {
    process.exitCode = await launchClaude(rest[0] === "--" ? rest.slice(1) : rest);
  }
} else if (cmd === "antigravity") {
  const { launchAntigravity } = await import("../src/channel/antigravity.js");
  process.exitCode = await launchAntigravity(rest[0] === "--" ? rest.slice(1) : rest);
} else if (cmd === "opencode") {
  const { launchOpencode } = await import("../src/channel/opencode.js");
  process.exitCode = await launchOpencode(rest[0] === "--" ? rest.slice(1) : rest);
} else if (cmd === "doctor") {
  const cfg = loadConfig();
  const { doctorLines, visionDoctorLine } = await import("../src/executor/native/doctor.js");
  for (const l of await doctorLines(cfg.executor)) console.log(l);
  console.log(await visionDoctorLine(cfg.provider));
} else if (cmd === "queue") {
  const { queueCommand } = await import("../src/live-queue.js");
  process.exitCode = await queueCommand(rest);
  if (!rest.length) {
    const { printWork } = await import("../src/queue-view.js");
    await printWork(Number(process.env.CODESKYDIVE_PORT || 18790));
  }
} else if (cmd === "jianying") {
  const { jianyingCommand } = await import("../src/jianying/cli.js");
  process.exitCode = await jianyingCommand(rest);
} else if (cmd === "trust") {
  const { trust } = await import("../src/trust.js");
  process.exitCode = trust(rest);
} else if (cmd === "token") {
  const { tokenCommand } = await import("../src/tokens-cli.js");
  process.exitCode = tokenCommand(rest);
} else if (cmd === "state") {
  const { stateCommand } = await import("../src/state-store/cli.js");
  process.exitCode = stateCommand(rest);
} else if (cmd === "traces") {
  const { tracesCommand } = await import("../src/telemetry/cli.js");
  process.exitCode = tracesCommand(loadConfig(), rest);
} else {
  console.log("usage: codeskydive serve [--port 18790] | mcp | restart | queue [--app <bundle id>]... [-- <command>] | claude [-- <claude args>] | antigravity [-- <agy args>] | opencode [-- <opencode args>] | channel [--tools-only] | doctor | jianying schedule|plan|rebuild <source> | trust allow|revoke <app> | trust list | token create|list|grant|revoke-app|revoke | state export [file] | state import <file> | traces [show <run id> | path]");
}
