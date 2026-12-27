// The codeSkydive app service: one local daemon that every agent connects to over MCP
// Streamable HTTP (http://127.0.0.1:<port>/mcp). Stateless per request; the Runtime (executor,
// vision provider, request queue) is shared, so agents never fight over the same window.
// The HUD drives the built-in agent through /agent, /agent/steer, /agent/stop and /events (SSE);
// an MCP agent that takes over its decisions attaches through /channel/* (agent/channel.js).
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { VERSION, VERSION_LABEL } from "./version.js";
import { createService } from "./service.js";
import { agentRoute } from "./agent/http.js";
import { pointRoute } from "./point/http.js";
import { platform } from "./platform/index.js";
import { mcpLine } from "./mcplog.js";
import { modelStatus, noteClient } from "./status.js";
import { voiceRoute, voiceUpgrade } from "./voice/routes.js";
import { localPacksRoute } from "./modelpacks/index.js";
import { getPackManager, defaultPacksSettingsFile } from "./modelpacks/instance.js";
import { audioUpgrade } from "./agent/audio.js";
import { guidesRoute } from "./guides.js";
import { providersRoute } from "./provider-ops.js";
import { browserList } from "./executor/browsers.js";
import { osaStats } from "./osa/pool.js";
import { mcpBrowserAllowed } from "./executor/mcp-browser.js";
import { authenticateRequest, httpErrorJson } from "./tokens.js";
import { isLoopbackHost, isLoopbackOrigin } from "./local-request.js";
import { readJson, RequestBodyError } from "./http-body.js";

const GENERIC_UA = /^(node|undici|curl|python|axios|got|fetch|mozilla)/i;
const SELF_CLIENT = /^(?:codeskydive|openskydive)$/i;

function uaToken(req) {
  const ua = String(req.headers?.["user-agent"] ?? "").trim();
  const token = ua.split(/[\s(]/)[0];
  return token && !GENERIC_UA.test(token) ? token.slice(0, 60) : null;
}

// Recover the MCP client name for a stateless HTTP request: explicit header/query, the session id
// issued on initialize, a non-generic User-Agent token, or the most recent initialize client.
export function resolveHttpClient(req, url, body, sessions, seen) {
  const msgs = Array.isArray(body) ? body : body ? [body] : [];
  const initName = msgs.find((m) => m?.method === "initialize")?.params?.clientInfo?.name;
  const header = req.headers["x-codeskydive-client"] ?? req.headers["x-openskydive-client"] ?? url.searchParams.get("client");
  if (typeof header === "string" && header.trim()) return { client: header.trim().slice(0, 60), sessionId: null };
  if (initName) {
    const raw = String(initName).trim().slice(0, 60);
    const client = SELF_CLIENT.test(raw) ? (uaToken(req) ?? raw) : raw;
    const sid = randomUUID();
    sessions.set(sid, client);
    if (sessions.size > 200) sessions.delete(sessions.keys().next().value);
    return { client, sessionId: sid };
  }
  const sid = req.headers["mcp-session-id"];
  if (typeof sid === "string" && sessions.has(sid)) return { client: sessions.get(sid), sessionId: null };
  const token = uaToken(req);
  if (token) return { client: token, sessionId: null };
  return { client: seen.lastClient?.name ?? "unknown", sessionId: null };
}

// Exit status of a service whose port another program holds (ServiceSupervisor.swift portInUse).
export const PORT_IN_USE = 98;

// Enforce HTTP bearer auth and per-client token route scoping (docs/client-tokens.md).
export function authorizeHttp(req, res, url, { masterToken = null, store = null } = {}) {
  const auth = authenticateRequest(req, url, { masterToken, store });
  if (!auth.ok) {
    res.writeHead(auth.status, { "content-type": "application/json" });
    res.end(httpErrorJson(auth.code, auth.message));
    return null;
  }
  if (auth.kind === "client" && url.pathname !== "/mcp") {
    res.writeHead(403, { "content-type": "application/json" });
    res.end(httpErrorJson("token_scope_denied", "Client tokens may only access /mcp"));
    return null;
  }
  return auth;
}

export function serve({ port = 18790, host = "127.0.0.1", token = process.env.CODESKYDIVE_TOKEN, stateFile, tokensFile } = {}) {
  const { rt, runs, voice, tokenStore, started, close } = createService({ stateFile, tokensFile, port });
  const seen = {};
  const sessions = new Map();
  // Local model packs: settings persist in <stateDir>/modelpacks/packs.json (shared with the agent loop's DCC gate).
  const packsFile = defaultPacksSettingsFile();
  try { mkdirSync(dirname(packsFile), { recursive: true }); } catch { /* best effort */ }
  const packManager = getPackManager({ log: rt.log, settingsFile: packsFile });

  const http = createServer(async (req, res) => {
    if (!isLoopbackHost(req.headers.host)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(httpErrorJson("local_host", "The service only accepts a loopback Host header"));
      return;
    }
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!isLoopbackOrigin(req.headers.origin)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(httpErrorJson("local_origin", "The service only accepts local or loopback browser origins"));
      return;
    }
    if (url.pathname === "/health") {
      const ax = await platform.axTrusted();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ name: "codeskydive", version: VERSION, versionLabel: VERSION_LABEL, started, provider: rt.cfg.provider.name, model: rt.cfg.provider.model,
        mcp_output_mode: rt.cfg.mcpOutputMode ?? "compatible",
        agent: { provider: rt.cfg.agent?.provider ?? rt.cfg.provider.name, active_run: runs.active && !runs.active.result ? runs.active.id : null },
        models: modelStatus(rt, seen, runs.channel), decider: runs.deciderInfo(), lanes: rt.lanes.detail(), ax_trusted: ax,
        osa: osaStats() }));
      return;
    }
    const auth = authorizeHttp(req, res, url, { masterToken: token, store: tokenStore });
    if (!auth) return;
    if (url.pathname === "/shutdown" && req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      setImmediate(stop);
      return;
    }
    if (url.pathname === "/events" || url.pathname.startsWith("/agent")) return agentRoute(req, res, url, runs);
    if (url.pathname === "/point" || url.pathname.startsWith("/point/")) return pointRoute(req, res, url, rt.points);
    if (url.pathname.startsWith("/channel/")) return runs.channel.route(req, res, url);
    if (url.pathname.startsWith("/voice/")) return voiceRoute(req, res, url, voice);
    if (url.pathname.startsWith("/local-packs") && await localPacksRoute(req, res, url, packManager)) return;
    if (url.pathname === "/guides" || url.pathname.startsWith("/guides/")) return guidesRoute(req, res, url);
    if (url.pathname === "/providers" || url.pathname.startsWith("/providers/")) return providersRoute(req, res, url, rt);
    // Settings › Browsers: the installed browsers and their switches, read only; only the app writes them (browsers.js).
    if (url.pathname === "/browsers" && req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ browsers: browserList(), mcp: mcpBrowserAllowed() })); return; }
    if (url.pathname !== "/mcp") { res.writeHead(404).end(); return; }
    try {
      const body = await readJson(req, { empty: undefined });
      rt.log(mcpLine(req, body, auth.token));
      const resolved = resolveHttpClient(req, url, body, sessions, seen);
      const client = auth.token && resolved.client === "unknown" ? auth.token.name : resolved.client;
      const { sessionId } = resolved;
      noteClient(seen, body, client);
      if (sessionId) res.setHeader("mcp-session-id", sessionId);
      // The MCP session owns the element indices it read; without one, the token or client name does.
      const sid = req.headers["mcp-session-id"];
      const owner = typeof sid === "string" && sid ? `session:${sid}` : sessionId ? `session:${sessionId}` : auth.token ? `token:${auth.token.id}:${client}` : null;
      const server = rt.server(client, owner, auth.token);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      rt.log(`http error ${e.message}`);
      const status = e instanceof RequestBodyError ? e.status : 500;
      if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: e.message }, id: null }));
    }
  });

  http.on("upgrade", (req, socket) => {
    if (!isLoopbackHost(req.headers.host) || !isLoopbackOrigin(req.headers.origin)) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const url = new URL(req.url, `http://${req.headers.host}`);
    const auth = authenticateRequest(req, url, { masterToken: token, store: tokenStore, allowQueryToken: true });
    if (!auth.ok) { socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n"); return; }
    if (auth.kind === "client") { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
    const log = (m) => rt.log(m);
    if (!voiceUpgrade(req, socket, url, voice, log) && !audioUpgrade(req, socket, url, runs, log)) socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
  });
  // Another program on the port: say so and exit with PORT_IN_USE, so the app picks a free port
  // (ServiceSupervisor) instead of restarting into the same wall.
  http.on("error", (e) => {
    rt.log(e.code === "EADDRINUSE" ? `app: port ${port} is in use by another program` : `app: cannot listen: ${e.message}`);
    process.exit(e.code === "EADDRINUSE" ? PORT_IN_USE : 1);
  });
  http.listen(port, host, () => rt.log(`app: listening on http://${host}:${port}/mcp`));
  const stop = async () => {
    http.close();
    try { packManager.stop?.(); } catch { /* never block shutdown */ }
    await close();
    process.exit(0);
  };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, stop);
  return http;
}
