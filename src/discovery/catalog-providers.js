// Model providers as discovery actions (docs/relay-providers.md): an agent adds a relay (中转站) or any
// OpenAI Chat Completions, OpenAI Responses, Anthropic Messages or Gemini endpoint the user names, finds its
// models, tests it (text or a visual grounding probe), switches to it and reports back, without the user
// opening Settings. Handled by src/provider-ops.js, the same code the app's Settings > Model uses.
const NAME = { type: "string", minLength: 1, maxLength: 48, description: "Provider name: letters, digits, '.', '_' or '-' (e.g. my-relay)" };
const FORMAT = { type: "string", enum: ["auto", "openai", "responses", "anthropic", "gemini"], description: "API format: openai (Chat Completions, <base_url>/chat/completions), responses (OpenAI Responses, <base_url>/responses), anthropic (Messages, <base_url>/messages), gemini (Gemini generateContent) or auto (default for a new provider: test and keep the one that answers)" };
const AUTH = { type: "string", enum: ["x-api-key", "bearer"], description: "Anthropic format only: how the key is sent (default x-api-key; bearer for relays set up for ANTHROPIC_AUTH_TOKEN; the test finds it by itself)" };
const CONVENTION = { type: "string", enum: ["norm1000", "norm1000yx", "norm1", "pixels"], description: "Coordinate convention of the model's click answers (default pixels; Qwen models: norm1000; Gemini native: norm1000yx)" };
const FOR = { type: "string", enum: ["both", "vision", "planner"], description: "What it serves: vision (finding what to click), planner (the command bar's built-in agent) or both (default)" };

export const PROVIDER_DOMAIN = {
  app: "providers",
  name: "Model providers",
  aliases: ["provider", "model", "relay", "proxy", "中转站", "中转", "供应商", "模型", "api key", "base url", "openai compatible", "openai responses", "gemini", "anthropic", "claude", "messages api", "fallback", "failover", "备用", "cc switch", "ccswitch", "openrouter"],
  description: "codeSkydive's own model providers: list them, find the models an endpoint serves, add a relay (中转站) or any OpenAI Chat Completions, Responses, Anthropic Messages or Gemini API with its base URL, key and models, test it, switch vision and planner models, give it fallbacks, remove it.",
};

const op = (o) => ({ app: "providers", platform: "all", requiresApp: false, kind: "providers", ...o });

export const PROVIDER_ACTIONS = [
  op({
    id: "providers.list", concurrency: "read_only", op: "list",
    keywords: ["list", "providers", "models", "current", "active", "in use", "当前", "模型"],
    description: "List codeSkydive's model providers, their model catalogs, which one serves vision and which plans, and where each key comes from (never the key).",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    notes: "key is one of saved (set through providers.set), app (pasted in Settings), env, config, command or none.",
    example: { action_id: "providers.list", input: {} },
  }),
  op({
    id: "providers.set", concurrency: "exclusive", op: "set", write: true,
    keywords: ["add", "set", "configure", "relay", "中转站", "配置", "api key", "base url", "proxy", "switch", "use"],
    description: "Add or update a provider (a relay / 中转站, OpenAI Chat Completions, OpenAI Responses, Anthropic Messages or Gemini format): base URL, API key, model catalog, stream setting, fallbacks. With use: true it tests the connection and switches to it when the test passes.",
    inputSchema: {
      type: "object", required: ["name"], additionalProperties: false,
      properties: {
        name: NAME,
        base_url: { type: "string", maxLength: 300, description: "The provider's base URL, e.g. https://relay.example.com/v1 (/v1 added when no path for OpenAI/Responses; /v1beta for Gemini when no path; Anthropic normalized to end in /v1)" },
        format: FORMAT,
        auth: AUTH,
        fallbacks: { type: "array", maxItems: 5, items: { type: "string", maxLength: 48 }, description: "Saved providers to try, in order, when this one does not answer, refuses the key, rate limits or fails (e.g. [\"backup-relay\", \"local-qwen4\"]); [] clears them" },
        api_key: { type: "string", maxLength: 400, description: "The provider's API key; stored for codeSkydive only (never in config.json or a log)" },
        model: { type: "string", maxLength: 200, description: "Default model name as the provider knows it, e.g. gpt-4o, claude-sonnet-4-5 or qwen2.5-vl-72b-instruct" },
        models: { type: "array", maxItems: 500, items: { type: "string", maxLength: 200 }, description: "Model catalog saved on this provider (e.g. picked from providers.models)." },
        vision_model: { type: "string", maxLength: 200, description: "Model from this provider used for vision when it is the vision provider (overrides its default model for vision only)." },
        planner_model: { type: "string", maxLength: 200, description: "Model from this provider used by the planner when it is the planner provider (agent.model)." },
        convention: CONVENTION,
        stream: { type: "boolean", description: "Stream answers (default true; turn off for a relay that breaks on streaming). Honored by both planner and vision." },
        use: { type: "boolean", description: "Test, then switch to it when the test passes" },
        for: FOR,
        force: { type: "boolean", description: "With use: switch even when the test fails" },
        test: { type: "boolean", description: "With use: false skips the test" },
      },
    },
    notes: "Never repeat the key back to the user. Result: saved (where the key comes from, the format, models), test {ok, format, status, error, hint, models, model_listed}, switched, and the provider list. When test.model_listed is false, offer the names in test.models. Use vision_model and planner_model with for: both to give vision and planning different models on one provider.",
    example: { action_id: "providers.set", input: { name: "my-relay", base_url: "https://relay.example.com/v1", api_key: "<the user's key>", model: "gpt-4o", use: true } },
  }),
  op({
    id: "providers.test", concurrency: "read_only", op: "test", write: true,
    keywords: ["test", "check", "connection", "ping", "测试", "连通", "relay", "models"],
    description: "Test a provider: one tiny request in its format (OpenAI Chat Completions, OpenAI Responses, Anthropic Messages or Gemini) with its URL, key and model, plus the model names it lists.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { name: NAME, base_url: { type: "string", maxLength: 300 }, api_key: { type: "string", maxLength: 400 }, model: { type: "string", maxLength: 200 }, format: FORMAT, auth: AUTH, stream: { type: "boolean" }, convention: CONVENTION },
    },
    notes: "Give name for a saved provider (other fields override it for this test only), or base_url and model (and api_key) for an unsaved one. format auto tries openai, anthropic, responses, then gemini; the result's format says which answered.",
    example: { action_id: "providers.test", input: { name: "my-relay" } },
  }),
  op({
    id: "providers.models", concurrency: "read_only", op: "models", write: true,
    keywords: ["models", "fetch models", "discover", "list models", "endpoint", "模型列表", "拉取模型", "获取模型"],
    description: "Ask a provider or relay which models it serves, using its base URL, API key and format, without saving it.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { name: NAME, base_url: { type: "string", maxLength: 300 }, api_key: { type: "string", maxLength: 400 }, format: FORMAT, auth: AUTH },
    },
    notes: "Give name for a saved provider (its saved base URL and key are used unless overridden), or base_url for an unsaved one; no model is needed. Result: ok, format, base_url, models (ids, endpoint order), error, hint. OpenAI/Responses list via Bearer on /models, Anthropic via x-api-key, Gemini via x-goog-api-key; auto tries OpenAI, Anthropic, then Gemini. Nothing is saved or revealed.",
    example: { action_id: "providers.models", input: { base_url: "https://relay.example.com/v1", api_key: "<the user's key>" } },
  }),
  op({
    id: "providers.vision_test", concurrency: "read_only", op: "vision_test", write: true,
    keywords: ["vision test", "grounding test", "coordinates test", "视觉实测", "定位测试", "看图测试"],
    description: "Test visual grounding on a provider: sends a small generated test image (a red square on a plain background) and checks whether the model returns a valid coordinate point near it.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { name: NAME, base_url: { type: "string", maxLength: 300 }, api_key: { type: "string", maxLength: 400 }, model: { type: "string", maxLength: 200 }, format: FORMAT, auth: AUTH, stream: { type: "boolean" }, convention: CONVENTION },
    },
    notes: "ok means a valid point inside the image was returned; vision means it landed near the target square. Use it before assigning a model to vision to rule out text-only models.",
    example: { action_id: "providers.vision_test", input: { name: "my-relay", model: "qwen-vl-max" } },
  }),
  op({
    id: "providers.use", concurrency: "exclusive", op: "use", write: true,
    keywords: ["use", "switch", "activate", "切换", "启用", "provider"],
    description: "Switch codeSkydive to a saved provider for vision, planning or both; applies to the next click and task, no restart.",
    inputSchema: { type: "object", required: ["name"], additionalProperties: false, properties: { name: NAME, for: FOR, vision_model: { type: "string", maxLength: 200 }, planner_model: { type: "string", maxLength: 200 } } },
    notes: "Optionally pass vision_model and planner_model to pick specific models from this provider's catalog for each role.",
    example: { action_id: "providers.use", input: { name: "my-relay" } },
  }),
  op({
    id: "providers.remove", concurrency: "exclusive", op: "remove", write: true,
    keywords: ["remove", "delete", "删除", "provider"],
    description: "Remove a provider and its saved key; the last provider stays.",
    inputSchema: { type: "object", required: ["name"], additionalProperties: false, properties: { name: NAME } },
    notes: "Only when the user asked to remove it.",
    example: { action_id: "providers.remove", input: { name: "my-relay" } },
  }),
];
