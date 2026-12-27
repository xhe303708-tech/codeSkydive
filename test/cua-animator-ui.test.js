// Contracts for the DSH CUA feedback UI port: the vendored native animator, its host protocol,
// target-window metadata in step events, and the WinUI companion integration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(root, rel), "utf8");
const animatorDir = join(root, "vendor", "cua-animator");
const animatorExe = join(animatorDir, "codeskydive-cua-animator.exe");

test("DSH CUA animation runtime is vendored with its MIT license and packaging", () => {
  assert.equal(existsSync(animatorExe), true, "native animator must be present");
  const license = read("vendor/cua-animator/LICENSE");
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) 2026 DeepSeek/);
  assert.match(read("vendor/cua-animator/README.md"), /dsh-cua-animations/);
  const patch = read("vendor/cua-animator/PATCH.md");
  assert.match(patch, /Height >= 40 \* scale/);
  assert.match(patch, /WDA_NONE/);
  assert.match(patch, /SetWindowDisplayAffinity\(Handle, 0\)/);
  assert.match(patch, /SetWindowDisplayAffinity\(HintSource\.Handle, 0\)/);
  assert.match(patch, /SetWindowDisplayAffinity\(PointerSource\.Handle, 0\)/);
  const record = JSON.parse(read("vendor/cua-animator/codeskydive-cua-animator.json"));
  assert.match(record.patch, /taskbar/);
  assert.match(record.patch, /WDA_NONE/);
  assert.equal(record.sha256.toLowerCase(), createHash("sha256").update(readFileSync(animatorExe)).digest("hex"));
  assert.match(read("NOTICE.md"), /dsh-cua-animations/);
  const project = read("app-win/src/codeSkydive.Win/codeSkydive.Win.csproj");
  assert.ok(project.includes('vendor\\cua-animator\\**'));
  assert.ok(project.includes('Link="cua-animator\\%'));
});

test("the WinUI companion uses the DSH CUA animator first and keeps the legacy cursor fallback", () => {
  const companion = read("app-win/src/codeSkydive.Win/Companion/CursorCompanion.cs");
  const client = read("app-win/src/codeSkydive.Win/Companion/DshCuaAnimatorClient.cs");
  assert.match(companion, /DshCuaAnimatorClient\? cuaAnimator/);
  assert.match(companion, /EnsureCuaAnimator\(\)/);
  assert.match(companion, /FollowCua\(cua,/);
  assert.match(companion, /PlayAndSettle\(id, handle, x, y, "click", clicks, holdMs:/);
  assert.match(companion, /PlayAndSettle\(id, handle, x, y, "drag"/);
  assert.match(companion, /CursorAnimatorClient\? animator/);
  assert.match(companion, /activeCua\.ClearAll\(\)/);
  assert.match(companion, /activeCua\?\.Dispose\(\)/);
  assert.match(client, /WriteString\("method", "configure"\)/);
  assert.match(client, /WriteString\("method", "point"\)/);
  assert.match(client, /WriteString\("method", "settle"\)/);
  assert.match(client, /WriteString\("method", "clear"\)/);
  assert.match(client, /WriteString\("kind", gesture\)/);
  assert.match(client, /WriteNumber\("count", Math\.Max\(1, count\)\)/);
  assert.match(client, /WriteNumber\("holdMs", Math\.Max\(0, holdMs\)\)/);
  // The input is ready as soon as the point is written; the reply at the dispatch point only settles.
  assert.match(client, /\}, \(\) => Settle\(owner, window\)\);/);
  assert.match(client, /try \{ onReady\?\.Invoke\(\); \} catch \{ \}/);
  assert.match(companion, /public void Prewarm\(\)/);
  assert.match(client, /codeskydive-cua-animator\.exe/);
});

test("step events carry the HWND, window frame, drag endpoint and click metadata used by the CUA UI", () => {
  const step = read("src/step.js");
  const local = read("src/agent/local-visual.js");
  const agentClient = read("app-win/src/codeSkydive.Win/CommandBar/AgentClient.cs");
  const decode = read("app-win/src/codeSkydive.Win/CommandBar/AgentClient.Step.cs");
  const resolver = read("app-win/src/codeSkydive.Win/Companion/CuaTargetResolver.cs");
  const wire = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs");
  assert.match(step, /export function windowTarget\(frame\)/);
  assert.match(step, /window: id/);
  assert.match(step, /to: screenTo/);
  assert.match(step, /count != null && \{ count \}/);
  assert.match(local, /window_frame:/);
  assert.match(local, /raw\.windowId \?\? raw\.id/);
  assert.match(agentClient, /long\? Window = null, ScreenRect\? WindowFrame = null, ScreenPoint\? To = null, int\? Count = null, int\? HoldMs = null/);
  assert.match(decode, /ParseWindow\(root\), ParseWindowFrame\(root\), ParseTo\(root\), ParseInt\(root, "count"\), ParseInt\(root, "hold_ms"\)/);
  assert.match(decode, /static long\? ParseWindow/);
  assert.match(decode, /static ScreenRect\? ParseWindowFrame/);
  assert.match(resolver, /CandidateScore\(hwnd, rect, frameHint, app\)/);
  assert.match(resolver, /FrameMatch\(rect, hinted\) >= 0\.85/);
  assert.match(resolver, /MatchesApp\(hwnd, app!\)/);
  assert.match(wire, /app: app/);
});

test("the real DSH animator accepts codeSkydive's configure/point/settle/clear protocol", { skip: process.platform !== "win32" || !existsSync(animatorExe) }, async () => {
  const lines = [
    { id: 1, method: "configure", reducedMotion: false, defaultHint: "codeSkydive is operating", defaultShortHint: "Operating" },
    { id: 2, method: "point", owner: "protocol-smoke", window: "1", timeoutMs: 10000, pointer: { x: 12, y: 34, gesture: { kind: "click", count: 1, holdMs: 0 } } },
    { id: 3, method: "settle", owner: "protocol-smoke", window: "1" },
    { id: 4, method: "clear", owner: "protocol-smoke" },
  ];
  const child = spawn(animatorExe, [], { cwd: animatorDir, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  child.stdin.write(lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const ending = setTimeout(() => child.stdin.end(), 800);
  const timer = setTimeout(() => { child.kill(); }, 10000);
  const result = await exited;
  clearTimeout(timer);
  clearTimeout(ending);
  assert.equal(result.code, 0, `animator exit (stderr: ${stderr})`);
  const replies = stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  assert.deepEqual(replies.map((reply) => reply.id), [1, 2, 3, 4]);
  assert.ok(replies.every((reply) => !("error" in reply)), JSON.stringify(replies));
  assert.equal(stderr, "");
});
