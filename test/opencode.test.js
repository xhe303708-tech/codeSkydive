// OpenCode CLI as the command bar's decider: the generated project config, headless run flags, and the
// channel delegation rule. No OpenCode process or network is started here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT, SERVER, configFor, errorFromEvent, errorFromLogLine, failureText, hostOpencodeDecider, opencodeBin, runArgs, turnText, writeConfig } from "../src/channel/opencode.js";
import { Channel } from "../src/agent/channel.js";
import { DECIDERS } from "../src/agent/settings.js";
import { instructions, systemPrompt } from "../src/channel/instructions.js";

test("opencode is a decider and always delegates to the attached OpenCode bridge", () => {
  assert.ok(DECIDERS.includes("opencode"));
  const channel = new Channel({ cfg: {}, log: () => {} }, null);
  assert.equal(channel.delegates({ decider: "opencode" }, undefined), true);
  assert.equal(channel.delegates({ decider: "local" }, undefined), false);
});

test("the generated OpenCode config gives the decider only the codeskydive MCP tools and the shared prompt", () => {
  const config = configFor({ node: "node.exe", bin: "codeskydive.js", port: 18796, token: "t", name: "win32" });
  const agent = config.agent[AGENT];
  assert.equal(agent.mode, "primary");
  assert.ok(agent.system.includes(systemPrompt("win32")));
  assert.ok(agent.system.includes(instructions("win32")));
  // The catch-all deny comes before the specific allow (OpenCode V1: the last matching rule wins).
  assert.deepEqual(Object.entries(agent.permission), [["*", "deny"], ["codeskydive_*", "allow"]]);
  const server = config.mcp.servers[SERVER];
  assert.equal(server.type, "local");
  assert.deepEqual(server.command, ["node.exe", "codeskydive.js", "channel", "--tools-only"]);
  assert.equal(server.environment.CODESKYDIVE_PORT, "18796");
  assert.equal(server.environment.CODESKYDIVE_TOKEN, "t");
  assert.equal(server.timeout.execution, 120000);
});

test("OpenCode runs headless with JSON events, its agent, the session and no duplicate flags", () => {
  const args = runArgs([], { model: "opencode/deepseek-v4.1-flash-free", session: "ses_1" });
  assert.deepEqual(args.slice(0, 5), ["run", "--format", "json", "--print-logs", "--auto"]);
  assert.deepEqual(args.slice(args.indexOf("--agent"), args.indexOf("--agent") + 2), ["--agent", AGENT]);
  assert.deepEqual(args.slice(args.indexOf("-m"), args.indexOf("-m") + 2), ["-m", "opencode/deepseek-v4.1-flash-free"]);
  assert.deepEqual(args.slice(args.indexOf("--session"), args.indexOf("--session") + 2), ["--session", "ses_1"]);
  const own = runArgs(["--model", "own", "--agent", "own", "--session", "own"], { model: "x", session: "y" });
  assert.equal(own.filter((v) => v === "--model" || v === "-m").length, 1);
  assert.equal(own.filter((v) => v === "--agent").length, 1);
  assert.equal(own.filter((v) => v === "--session").length, 1);
});

test("each channel task or correction is the channel text the other deciders get", () => {
  const task = { type: "task", run_id: "r1", thread_id: "t1", text: "open Calculator" };
  assert.match(turnText(task), /^<channel [^>]*kind="task"[\s\S]*open Calculator\n<\/channel>$/);
  assert.match(turnText({ type: "steer", run_id: "r1", text: "stop" }), /Correction for the task in progress:\nstop/);
});

test("writeConfig creates the session dir and a loadable JSON config", () => {
  const dir = mkdtempSync(join(tmpdir(), "osd-opencode-"));
  const file = writeConfig(join(dir, "sessions"), { node: "node.exe", bin: "b.js", port: 18790 });
  assert.ok(existsSync(file));
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(parsed.mcp.servers[SERVER].environment.CODESKYDIVE_PORT, "18790");
});

test("Windows picks the npm-installed OpenCode executable when present", () => {
  if (process.platform !== "win32") return;
  const dir = mkdtempSync(join(tmpdir(), "osd-opencode-bin-"));
  const binDir = join(dir, "npm", "node_modules", "opencode-ai", "bin");
  mkdirSync(binDir, { recursive: true });
  const exe = join(binDir, "opencode.exe");
  writeFileSync(exe, "");
  assert.equal(opencodeBin({ APPDATA: dir }), exe);
  assert.equal(opencodeBin({ APPDATA: dir, CODESKYDIVE_OPENCODE_BIN: "C:/custom/opencode.exe" }), "C:/custom/opencode.exe");
});

test("the managed decider stays idle with a clear log when OpenCode is not installed", () => {
  const logs = [];
  const rt = { cfg: { agent: { decider: "opencode" } }, log: () => {} };
  const host = hostOpencodeDecider(rt, {
    env: { ...process.env, CODESKYDIVE_OPENCODE_BIN: "C:/definitely-missing/opencode.exe" },
    log: (m) => logs.push(m),
  });
  assert.ok(logs.some((m) => /not found/.test(m)), logs.join("\n"));
  host.sync("auto");
  host.stop();
});

test("OpenCode API errors from stderr or JSON events become a reportable failure", () => {
  const limit = 'timestamp=2026-12-26T21:07:30.674Z level=ERROR run=d41315fa message="stream error" providerID=opencode modelID=deepseek-v4.1-flash-free error.error="AI_APICallError: Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go?utm_source=gateway&utm_medium=refusal&utm_campaign=free-limit"';
  assert.match(errorFromLogLine(limit), /Free usage limit reached/);
  assert.match(failureText("请打开浏览器", errorFromLogLine(limit)), /免费模型额度已用完.*换一个免费模型|登录 OpenCode 账号/);
  assert.match(failureText("open the browser", errorFromLogLine(limit)), /free model limit.*another free model/i);
  assert.equal(errorFromLogLine("timestamp=x level=INFO message=stream providerID=opencode"), "");
  const missing = 'timestamp=x level=ERROR message=failed ref=err_1 error="ProviderModelNotFoundError: Model not found: opencode/glm-5.3-flash-free. Did you mean: deepseek-v4.1-flash-free?" cause="stack"';
  assert.match(errorFromLogLine(missing), /ProviderModelNotFoundError: Model not found/);
  assert.match(failureText("打开记事本", errorFromLogLine(missing)), /OpenCode 执行失败.*ProviderModelNotFoundError/);
  assert.match(errorFromEvent({ name: "UnknownError", data: { message: "Unexpected server error" } }), /Unexpected server error/);
});

test("the launcher kills a hung OpenCode run and replies done:false to the service", () => {
  const source = readFileSync(new URL("../src/channel/opencode.js", import.meta.url), "utf8");
  assert.match(source, /if \(!failure\) \{[\s\S]*?child\.kill\(\)/);
  assert.match(source, /reportFailure\(\{ base, headers, runId: turn\.runId/);
  assert.match(source, /done: false, standby: false/);
  assert.match(source, /5 \* 60_000/);
  assert.match(source, /"--print-logs"/);
});
