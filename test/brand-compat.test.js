import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 as path } from "node:path";
import { EventEmitter } from "node:events";
import { withEnvAliases, syncEnvAliases } from "../src/env-compat.js";
import { configPathWithLegacy, stateDirWithLegacy } from "../src/platform/brand-paths.js";
import { win32Platform, appHandler } from "../src/platform/win32.js";
import { loadConfig, resolveApiKey, storedKeyVar } from "../src/config.js";
import { resolveHttpClient } from "../src/http.js";
import { sharedEntry } from "../src/channel/antigravity.js";

test("withEnvAliases mirrors legacy OPENSKYDIVE_* and lets CODESKYDIVE_* win conflicts", () => {
  const view = withEnvAliases({ OPENSKYDIVE_MODEL: "legacy-model", OPENSKYDIVE_PORT: "19001", CODESKYDIVE_PORT: "19002", OTHER: "x" });
  assert.equal(view.CODESKYDIVE_MODEL, "legacy-model");
  assert.equal(view.OPENSKYDIVE_MODEL, "legacy-model");
  assert.equal(view.CODESKYDIVE_PORT, "19002");
  assert.equal(view.OPENSKYDIVE_PORT, "19002");
  assert.equal(view.OTHER, "x");
});

test("syncEnvAliases updates a mutable env object in place", () => {
  const env = { OPENSKYDIVE_CUSTOM_FLAG: "1" };
  syncEnvAliases(env);
  assert.equal(env.CODESKYDIVE_CUSTOM_FLAG, "1");
  assert.equal(env.OPENSKYDIVE_CUSTOM_FLAG, "1");
});

test("resolveApiKey accepts legacy OPENSKYDIVE_KEY_<provider> variables", () => {
  const p = { name: "my-provider", baseUrl: "http://127.0.0.1:9", model: "m" };
  const legacyVar = storedKeyVar(p.name).replace("CODESKYDIVE_", "OPENSKYDIVE_");
  assert.equal(resolveApiKey(p, { [legacyVar]: "sk-legacy-secret" }), "sk-legacy-secret");
});

test("loadConfig honors legacy OPENSKYDIVE_PROVIDER and OPENSKYDIVE_MODEL in a plain env object", () => {
  const dir = mkdtempSync(join(tmpdir(), "csd-brand-test-"));
  try {
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify({ providers: [{ name: "legacy-prov", baseUrl: "http://127.0.0.1:9/v1", model: "m0" }] }));
    const cfg = loadConfig({ CODESKYDIVE_CONFIG: file, OPENSKYDIVE_PROVIDER: "legacy-prov", OPENSKYDIVE_MODEL: "m-legacy" });
    assert.equal(cfg.provider.name, "legacy-prov");
    assert.equal(cfg.provider.model, "m-legacy");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("brand-paths migrates or falls back to legacy config/state without side effects on fake paths", () => {
  const noFs = { existsSync: () => false, renameSync: () => { throw new Error("must not move"); }, copyFileSync: () => { throw new Error("must not copy"); }, mkdirSync: () => {} };
  assert.equal(stateDirWithLegacy("/new/state", "/old/state", noFs), "/new/state");
  assert.equal(configPathWithLegacy("/new/config.json", "/old/config.json", undefined, noFs), "/new/config.json");
  assert.equal(configPathWithLegacy("/new/config.json", "/old/config.json", "/explicit.json", noFs), "/explicit.json");

  const existsMap = { "/old/state": true, "/old/config.json": true };
  const failMove = { existsSync: (p) => !!existsMap[p], renameSync: () => { throw new Error("locked"); }, copyFileSync: () => { throw new Error("denied"); }, mkdirSync: () => {} };
  assert.equal(stateDirWithLegacy("/new/state", "/old/state", failMove), "/old/state");
  assert.equal(configPathWithLegacy("/new/config.json", "/old/config.json", undefined, failMove), "/old/config.json");

  let moved = 0, copied = 0;
  const okFs = { existsSync: (p) => !!existsMap[p], renameSync: (a, b) => { moved++; existsMap[a] = false; existsMap[b] = true; }, copyFileSync: () => { copied++; existsMap["/new/config.json"] = true; }, mkdirSync: () => {} };
  assert.equal(stateDirWithLegacy("/new/state", "/old/state", okFs), "/new/state");
  assert.equal(moved, 1);
  assert.equal(configPathWithLegacy("/new/config.json", "/old/config.json", undefined, okFs), "/new/config.json");
  assert.equal(copied, 1);
});

test("win32Platform uses new state/config paths, offers legacy helpers, and dual pipe env vars", async () => {
  let captured = null;
  const fakeSpawn = (exe, args, opts) => {
    captured = { exe, opts };
    const em = new EventEmitter();
    em.unref = () => {};
    queueMicrotask(() => em.emit("spawn"));
    return em;
  };
  const fsDeps = { existsSync: () => false };
  const w = win32Platform({ env: { LOCALAPPDATA: "C:\\LocalTest", APPDATA: "C:\\RoamTest", OPENSKYDIVE_EXTRA: "yes" }, user: "tester", spawn: fakeSpawn, fsDeps });
  assert.equal(w.stateDir(), path.join("C:\\LocalTest", "codeSkydive"));
  assert.equal(w.configFile(), path.join("C:\\RoamTest", "codeSkydive", "config.json"));
  assert.ok(w.helperCandidates(null, "S").some((p) => p.endsWith("openskydive-native.exe")));
  await w.launchHelper("C:\\helper.exe", { socket: "\\\\.\\pipe\\custom-pipe" });
  assert.equal(captured.opts.env.CODESKYDIVE_NATIVE_SOCK, "\\\\.\\pipe\\custom-pipe");
  assert.equal(captured.opts.env.OPENSKYDIVE_NATIVE_SOCK, "\\\\.\\pipe\\custom-pipe");
  assert.equal(captured.opts.env.CODESKYDIVE_EXTRA, "yes");
});

test("appHandler falls back to legacy openskydive registry key", () => {
  const calls = [];
  const exe = appHandler((cmd, args) => {
    calls.push(args.join(" "));
    if (args.join(" ").includes("Classes\\openskydive\\")) return 'HKCU\\...\\command\n    (Default)    REG_SZ    "C:\\Old\\codeSkydive.exe" "%1"';
    throw new Error("missing new key");
  });
  assert.equal(exe, "C:\\Old\\codeSkydive.exe");
  assert.equal(calls.length, 2);
});

test("legacy x-openskydive-client header and SELF_CLIENT name are still recognized", () => {
  const r1 = resolveHttpClient({ headers: { "x-openskydive-client": "legacy-app" } }, new URL("http://127.0.0.1/mcp"), { method: "tools/list" }, new Map(), {});
  assert.equal(r1.client, "legacy-app");
  const r2 = resolveHttpClient({ headers: { "user-agent": "OpenSkydiveHelper/9.0" } }, new URL("http://127.0.0.1/mcp"), { method: "initialize", params: { clientInfo: { name: "openskydive" } } }, new Map(), {});
  assert.equal(r2.client, "OpenSkydiveHelper/9.0");
});

test("antigravity sharedEntry accepts legacy openskydive.js bridge and OPENSKYDIVE_PORT guard", () => {
  assert.equal(sharedEntry({ args: ["C:\\repo\\bin\\openskydive.js", "--tools-only"] }, () => true), true);
  assert.equal(sharedEntry({ args: ["C:\\repo\\bin\\openskydive.js", "--tools-only"], env: { OPENSKYDIVE_PORT: "1234" } }, () => true), false);
});
