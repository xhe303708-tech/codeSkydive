// The provider operations behind both entry points: execute_action providers.* over MCP
// (src/discovery/index.js) and /providers/* for the app's Settings (src/http.js). Each write re-reads
// config.json into the running service, so a switch applies to the next click and the next task without
// a restart. Log lines name the operation and provider only; keys never reach a log or a result.
import { loadConfig } from "./config.js";
import { Vision } from "./vision/index.js";
import { listProviders, setProvider, useProvider, removeProvider, readRoot, redact } from "./providers.js";
import { testProvider } from "./provider-test.js";
import { discoverProviderModels } from "./provider-models.js";
import { testVisionProvider } from "./provider-vision-test.js";
import { readJsonObject } from "./http-body.js";

export const PROVIDER_OPS = ["list", "set", "use", "test", "remove", "models", "vision_test"];

// config.json -> rt.cfg and a fresh vision provider.
export function reloadProviders(rt) {
  if (!rt.cfg?.file) return;
  const fresh = loadConfig({ ...process.env, CODESKYDIVE_CONFIG: rt.cfg.file });
  rt.cfg.providers = fresh.providers;
  rt.cfg.provider = fresh.provider;
  rt.cfg.agent = fresh.agent;
  const v = rt.engine?.vision;
  if (v instanceof Vision) rt.engine.vision = new Vision(fresh.provider, { fallback: v.fallback });
}

const list = (rt) => listProviders(rt.cfg.file);

// A saved provider with this input's unsaved changes, for a test or model listing before or
// without saving. A model is needed to test a command, but not to ask which models exist.
function probeTarget(rt, input, needModel) {
  const saved = (readRoot(rt.cfg.file).providers ?? []).find((p) => p?.name === input.name);
  if (!saved && !(input.base_url && (!needModel || input.model))) {
    throw new Error(input.name ? `unknown provider "${input.name}"` : needModel ? "give name, or base_url and model" : "give name, or base_url");
  }
  return {
    ...(saved ?? { name: input.name ?? "unsaved" }),
    ...(input.base_url && { baseUrl: input.base_url }), ...(input.model && { model: input.model }),
    ...(input.api_key && { apiKey: String(input.api_key).trim() }),
    ...(input.format && { format: input.format }), ...(input.auth && { auth: input.auth }),
    ...(typeof input.stream === "boolean" && { stream: input.stream }),
    ...(input.convention && { convention: input.convention }),
  };
}

const testTarget = (rt, input) => probeTarget(rt, input, true);
const modelsTarget = (rt, input) => probeTarget(rt, input, false);

// format "auto", or a new provider without one: test all formats and keep the one that answers.
async function detect(rt, input, deps) {
  const saved = (readRoot(rt.cfg.file).providers ?? []).find((p) => p?.name === input.name);
  const auto = input.format === "auto" || (!saved && !input.format);
  if (!auto || input.test === false || !(input.base_url ?? saved?.baseUrl)) return { input: input.format === "auto" ? { ...input, format: undefined } : input, test: null };
  const test = await testProvider(testTarget(rt, { ...input, format: "auto" }), deps);
  const format = test.ok || (test.status && ![404, 405].includes(test.status)) ? test.format : "openai";
  return { input: { ...input, format, ...(test.auth && { auth: test.auth }) }, test: { ...test, detected: test.ok } };
}

/** Run one operation; resolves to a JSON-able result ({ok: false, error} on a refused input). */
export async function providerOp(rt, op, input = {}, { client = "app", deps = {} } = {}) {
  try {
    if (op === "list") return { ok: true, ...list(rt) };
    if (op === "test") return { ...(await testProvider(testTarget(rt, input), deps)), name: input.name ?? null };
    if (op === "vision_test") return { ...(await testVisionProvider(testTarget(rt, input), deps)), name: input.name ?? null };
    if (op === "models") return { ...(await discoverProviderModels(modelsTarget(rt, input), deps)), name: input.name ?? null };
    if (op === "set") {
      const found = await detect(rt, input, deps);
      const saved = setProvider(rt.cfg.file, { ...found.input, use: false });
      rt.log?.(`providers: ${client} set ${saved.name}${saved.added ? " (new)" : ""} key=${saved.key}`);
      let test = null;
      let switched = null;
      if (input.use) {
        const use = input.for ?? "both";
        const visionModel = input.vision_model || input.model;
        const plannerModel = input.planner_model || input.model;
        // Test the model(s) the switch actually puts to work, not just the catalog default.
        if (input.test === false) test = null;
        else if (found.test && use !== "planner" && (!plannerModel || plannerModel === visionModel)) test = found.test;
        else if (use === "planner") test = found.test && input.model === plannerModel ? found.test : await testProvider(testTarget(rt, { name: saved.name, model: plannerModel, ...(input.stream !== undefined && { stream: input.stream }) }), deps);
        else {
          const vt = found.test && visionModel === input.model ? found.test : await testProvider(testTarget(rt, { name: saved.name, model: visionModel, ...(input.stream !== undefined && { stream: input.stream }) }), deps);
          if (!vt.ok || use !== "both" || !plannerModel || plannerModel === visionModel) test = vt;
          else {
            const pt = await testProvider(testTarget(rt, { name: saved.name, model: plannerModel, ...(input.stream !== undefined && { stream: input.stream }) }), deps);
            test = pt.ok ? vt : { ...pt, error: `planner model ${plannerModel}: ${pt.error ?? "failed"}` };
          }
        }
        if (!test || test.ok || input.force) {
          switched = useProvider(rt.cfg.file, { name: saved.name, for: input.for ?? "both", ...(input.vision_model && { vision_model: input.vision_model }), ...(input.planner_model && { planner_model: input.planner_model }) }).switched;
        }
      }
      reloadProviders(rt);
      if (switched) rt.log?.(`providers: ${client} use ${saved.name} for ${switched}`);
      const note = input.use && !switched ? "saved but not switched: the test failed (see test.error and test.hint); fix it and call providers.set again, or pass force: true" : undefined;
      test ??= found.test;
      return { ok: !input.use || !!switched, saved, ...(test && { test }), switched, ...(note && { note }), ...list(rt) };
    }
    if (op === "use") {
      const r = useProvider(rt.cfg.file, { name: input.name, for: input.for ?? "both", ...(input.vision_model && { vision_model: input.vision_model }), ...(input.planner_model && { planner_model: input.planner_model }) });
      reloadProviders(rt);
      rt.log?.(`providers: ${client} use ${r.name} for ${r.switched}`);
      return { ok: true, switched: r.switched, ...list(rt) };
    }
    if (op === "remove") {
      removeProvider(rt.cfg.file, { name: input.name });
      reloadProviders(rt);
      rt.log?.(`providers: ${client} remove ${input.name}`);
      return { ok: true, removed: input.name, ...list(rt) };
    }
    return { ok: false, error: `unknown operation "${op}"` };
  } catch (e) {
    return { ok: false, error: redact(e.message, input.api_key) };
  }
}

// GET /providers lists; POST /providers/<op> with a JSON body runs one operation (the app's Settings > Model).
export async function providersRoute(req, res, url, rt) {
  const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  const op = url.pathname === "/providers" ? "list" : url.pathname.slice("/providers/".length);
  if (!PROVIDER_OPS.includes(op)) return send(404, { ok: false, error: `unknown operation "${op}"` });
  if (op !== "list" && req.method !== "POST") return send(405, { ok: false, error: "use POST" });
  let input = {};
  if (req.method === "POST") {
    try { input = await readJsonObject(req); } catch (e) { return send(e.status ?? 400, { ok: false, error: e.message }); }
  }
  send(200, await providerOp(rt, op, input, { client: "app" }));
}
