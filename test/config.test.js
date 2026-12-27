import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, DEFAULT_PROVIDER, resolveApiKey, storedKeyVar } from "../src/config.js";
import { saveAgentSettings } from "../src/agent/settings.js";

function tmpConfig(raw) {
  const file = join(mkdtempSync(join(tmpdir(), "osd-cfg-")), "config.json");
  writeFileSync(file, typeof raw === "string" ? raw : JSON.stringify(raw, null, 2));
  return file;
}

test("loadConfig recovers when persisted provider name no longer matches providers[]", () => {
  const file = tmpConfig({
    provider: "zen",
    providers: [{ name: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", convention: "norm1000", stream: true }],
  });
  const cfg = loadConfig({ CODESKYDIVE_CONFIG: file });
  assert.equal(cfg.provider.name, "deepseek");
  assert.match(cfg.configWarning ?? "", /zen/);
});

test("loadConfig still throws when explicit CODESKYDIVE_PROVIDER env is missing", () => {
  const file = tmpConfig({
    provider: "deepseek",
    providers: [{ name: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", convention: "norm1000", stream: true }],
  });
  assert.throws(() => loadConfig({ CODESKYDIVE_CONFIG: file, CODESKYDIVE_PROVIDER: "missing" }), /provider "missing" not in/);
});

test("loadConfig recovers from empty providers array, corrupt JSON, BOM, and bad file convention", () => {
  const emptyFile = tmpConfig({ provider: "zen", providers: [] });
  const emptyCfg = loadConfig({ CODESKYDIVE_CONFIG: emptyFile });
  assert.equal(emptyCfg.provider.name, DEFAULT_PROVIDER.name);

  const corruptFile = tmpConfig("{ not valid json");
  const corruptCfg = loadConfig({ CODESKYDIVE_CONFIG: corruptFile });
  assert.equal(corruptCfg.provider.name, DEFAULT_PROVIDER.name);
  assert.ok(corruptCfg.configError, "reports configError for corrupt JSON");

  const bomFile = tmpConfig("\uFEFF" + JSON.stringify({
    provider: "custom",
    providers: [{ name: "custom", baseUrl: "http://127.0.0.1:8130/v1", model: "m", convention: "norm1000" }],
  }));
  assert.equal(loadConfig({ CODESKYDIVE_CONFIG: bomFile }).provider.name, "custom");

  const badConvFile = tmpConfig({
    provider: "custom",
    providers: [{ name: "custom", baseUrl: "http://127.0.0.1:8130/v1", model: "m", convention: "bogus" }],
  });
  const badConvCfg = loadConfig({ CODESKYDIVE_CONFIG: badConvFile });
  assert.equal(badConvCfg.provider.convention, "norm1000");
  assert.throws(
    () => loadConfig({ CODESKYDIVE_CONFIG: bomFile, CODESKYDIVE_CONVENTION: "bogus" }),
    /convention must be one of/,
  );
});

test("saveAgentSettings handles BOM and does not overwrite corrupt config.json", () => {
  const bomFile = tmpConfig("\uFEFF" + JSON.stringify({ provider: "q", providers: [DEFAULT_PROVIDER] }));
  const rt = { cfg: { file: bomFile, provider: DEFAULT_PROVIDER, providers: [DEFAULT_PROVIDER], agent: {} } };
  saveAgentSettings(rt, { decider: "local" });
  assert.equal(JSON.parse(readFileSync(bomFile, "utf8")).agent.decider, "local");

  const corruptFile = tmpConfig("{ broken");
  const rtCorrupt = { cfg: { file: corruptFile, provider: DEFAULT_PROVIDER, providers: [DEFAULT_PROVIDER], agent: {} } };
  saveAgentSettings(rtCorrupt, { decider: "local" });
  assert.equal(readFileSync(corruptFile, "utf8"), "{ broken", "corrupt file is preserved untouched");
});

test("a key pasted in the app reaches the provider through its stored-key variable; apiKeyEnv still wins", () => {
  assert.equal(storedKeyVar("deepseek-v4"), "CODESKYDIVE_KEY_DEEPSEEK_V4");
  const env = { CODESKYDIVE_KEY_DEEPSEEK_V4: "pasted", MY_KEY: "from-env" };
  assert.equal(resolveApiKey({ name: "deepseek-v4" }, env), "pasted");
  assert.equal(resolveApiKey({ name: "deepseek-v4", apiKeyEnv: "MY_KEY" }, env), "from-env");
  assert.equal(resolveApiKey({ name: "other" }, env), undefined);
});

test("service log buffering is opt-in through CODESKYDIVE_LOG_BUFFER_MS or logBufferMs", () => {
  const plainFile = tmpConfig({ provider: DEFAULT_PROVIDER.name, providers: [DEFAULT_PROVIDER] });
  assert.equal(loadConfig({ CODESKYDIVE_CONFIG: plainFile }).logBufferMs, 0);
  assert.equal(loadConfig({ CODESKYDIVE_CONFIG: plainFile, CODESKYDIVE_LOG_BUFFER_MS: "250" }).logBufferMs, 250);
  const bufferedFile = tmpConfig({ provider: DEFAULT_PROVIDER.name, providers: [DEFAULT_PROVIDER], logBufferMs: 120 });
  assert.equal(loadConfig({ CODESKYDIVE_CONFIG: bufferedFile }).logBufferMs, 120);
});

test("loadConfig resolves mcpOutputMode from config and CODESKYDIVE_MCP_OUTPUT_MODE", () => {
  const plainFile = tmpConfig({ provider: DEFAULT_PROVIDER.name, providers: [DEFAULT_PROVIDER] });
  assert.equal(loadConfig({ CODESKYDIVE_CONFIG: plainFile }).mcpOutputMode, "compatible");

  const compactFile = tmpConfig({ provider: DEFAULT_PROVIDER.name, providers: [DEFAULT_PROVIDER], mcpOutputMode: "compact" });
  assert.equal(loadConfig({ CODESKYDIVE_CONFIG: compactFile }).mcpOutputMode, "compact");
  assert.equal(loadConfig({ CODESKYDIVE_CONFIG: compactFile, CODESKYDIVE_MCP_OUTPUT_MODE: "compatible" }).mcpOutputMode, "compatible");

  const nestedFile = tmpConfig({ provider: DEFAULT_PROVIDER.name, providers: [DEFAULT_PROVIDER], mcp: { outputMode: "compact" } });
  assert.equal(loadConfig({ CODESKYDIVE_CONFIG: nestedFile }).mcpOutputMode, "compact");

  const badFile = tmpConfig({ provider: DEFAULT_PROVIDER.name, providers: [DEFAULT_PROVIDER], mcpOutputMode: "bogus" });
  const badCfg = loadConfig({ CODESKYDIVE_CONFIG: badFile });
  assert.equal(badCfg.mcpOutputMode, "compatible");
  assert.match(badCfg.configWarning ?? "", /mcpOutputMode/);

  assert.throws(
    () => loadConfig({ CODESKYDIVE_CONFIG: plainFile, CODESKYDIVE_MCP_OUTPUT_MODE: "bogus" }),
    /CODESKYDIVE_MCP_OUTPUT_MODE must be one of/,
  );
});
