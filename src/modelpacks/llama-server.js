// `llama-server` child-process lifecycle for the local model (contract v2 section 5.5).
//
// The server binds loopback only, on a free ephemeral port picked from the OS; a per-process random
// 32-byte hex API key is held in memory and sent as a Bearer token. The model loads once, serves
// grounding/monitor/local-plan requests over an OpenAI-compatible `/v1/chat/completions`, and is
// released after a configurable idle interval so VRAM frees; the next request lazily restarts it.
//
// Process spawning and the GPU probe are injected (`spawnImpl`, `execImpl`, `netImpl`, `healthFetch`)
// so tests drive a fake child with no real binary or GPU.

import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const requireNet = createRequire(import.meta.url)("node:net");
const requireChild = createRequire(import.meta.url)("node:child_process");

export const DEFAULT_CONTEXT = 8192;
export const DEFAULT_IMAGE_MIN_TOKENS = 256;
export const DEFAULT_IMAGE_MAX_TOKENS = 1536;

/** Pick a free ephemeral loopback port by listening on 0, then closing. */
export function freePort(netImpl) {
  const net = netImpl ?? requireNet;
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

/**
 * Command-line flags for `llama-server.exe`. mmproj and the Jinja template are added only when the
 * model folder holds them; `-ngl 0` is the CPU fallback, `99` offloads everything to the GPU.
 */
export function buildServerArgs({ modelDir, port, apiKey, ngl = 99, context = DEFAULT_CONTEXT,
  imageMinTokens = DEFAULT_IMAGE_MIN_TOKENS, imageMaxTokens = DEFAULT_IMAGE_MAX_TOKENS, files = {} }) {
  const args = [
    "-m", joinPath(modelDir, files.model ?? "model.gguf"),
    "--chat-template-file", joinPath(modelDir, files.template ?? "chat_template.jinja"),
    "--jinja",
    "-c", String(context),
    "--image-min-tokens", String(imageMinTokens),
    "--image-max-tokens", String(imageMaxTokens),
    "-ctk", "q8_0", "-ctv", "q8_0",
    "-ngl", String(ngl),
    "--host", "127.0.0.1",
    "--port", String(port),
    "--api-key", apiKey,
  ];
  if (files.mmproj) {
    args.splice(2, 0, "--mmproj", joinPath(modelDir, files.mmproj), "--mmproj-offload");
  }
  return args;
}

const joinPath = (dir, name) => `${dir.replace(/[\\/]+$/, "")}/${name}`;

/**
 * Starts the server and waits for it to answer on `/v1/models`.
 *
 * @returns {Promise<LlamaHandle>}
 */
export async function startLlamaServer({ exe, modelDir, files, apiKey, ngl = 99, port, spawnImpl,
  netImpl, healthFetch, log = () => {}, readyTimeoutMs = 90_000, healthIntervalMs = 700, context,
  imageMinTokens, imageMaxTokens }) {
  const apiKeyUsed = apiKey ?? randomBytes(16).toString("hex");
  const portUsed = port ?? await freePort(netImpl);
  const args = buildServerArgs({ modelDir, port: portUsed, apiKey: apiKeyUsed, ngl, files, context,
    imageMinTokens, imageMaxTokens });
  const spawn = spawnImpl ?? defaultSpawn;
  const child = spawn(exe, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    env: process.env });

  const handle = {
    child, port: portUsed, apiKey: apiKeyUsed, baseUrl: `http://127.0.0.1:${portUsed}/v1`,
    state: "starting", args, stopped: false,
    async waitReady() {
      const probe = healthFetch ?? defaultHealthFetch;
      const deadline = Date.now() + readyTimeoutMs;
      let lastErr = null;
      while (Date.now() < deadline) {
        if (this.stopped) throw new Error("server stopped while warming up");
        try {
          const res = await probe(`${this.baseUrl}/models`, apiKeyUsed);
          if (res.ok) { this.state = "ready"; return res; }
        } catch (e) { lastErr = e; }
        await sleep(healthIntervalMs);
      }
      throw new Error(`llama-server did not become ready within ${readyTimeoutMs} ms${lastErr ? `: ${lastErr.message}` : ""}`);
    },
    stop() {
      if (this.stopped) return;
      this.stopped = true; this.state = "stopped";
      try { child.kill(); } catch { /* already gone */ }
    },
  };

  child.stderr?.on("data", (d) => log(`llama-server: ${String(d).trim()}`));
  child.on("exit", (code) => { handle.state = "stopped"; log(`llama-server exited (${code})`); });
  return handle;
}

/** Idle timer: cleared on each inference (`touch`); expiry releases the server. `idleMinutes` 0 = never. */
export function idleReleaseTimer({ idleMinutes = 10, onExpiry, timers = defaultTimers, clock = Date.now }) {
  let timer = null;
  const idleMs = idleMinutes * 60_000;
  const arm = () => {
    clear();
    if (!idleMs) return;
    timer = timers.setTimeout(() => { timer = null; onExpiry(); }, idleMs);
    timer.unref?.();
  };
  const clear = () => { if (timer) { timers.clearTimeout(timer); timer = null; } };
  arm();
  return { touch: arm, clear, clearAndStop: clear };
}

/**
 * VRAM precheck: free GPU MiB must be at least `neededMiB + 1500`. A missing nvidia-smi (no NVIDIA
 * driver) is tolerated and reported as `unknown`; a probe error does not abort here.
 * Returns `{ok, freeMiB, backend, reason}`.
 */
export function precheckVram({ neededMiB, execImpl, log = () => {} }) {
  const margin = 1500;
  if (!execImpl) return { ok: true, freeMiB: null, backend: "unknown", reason: "probe skipped" };
  try {
    const out = execImpl("nvidia-smi", ["--query-gpu=memory.free", "--format=csv,noheader,nounits"], { timeoutMs: 5000 });
    const free = Number(String(out).trim().split(/\s+/)[0]);
    if (!Number.isFinite(free)) return { ok: true, freeMiB: null, backend: "unknown", reason: "no free reading" };
    const ok = free >= neededMiB + margin;
    return { ok, freeMiB: free, backend: "cuda13", reason: ok ? "vram ok" : `free ${free} MiB < needed ${neededMiB + margin} MiB` };
  } catch (e) {
    log(`vram probe skipped: ${e.message}`);
    return { ok: true, freeMiB: null, backend: "cpu", reason: "probe failed; falling back" };
  }
}

function defaultSpawn(cmd, args, opts) {
  return requireChild.spawn(cmd, args, opts);
}

async function defaultHealthFetch(url, apiKey) {
  const res = await globalThis.fetch(url, { headers: { authorization: `Bearer ${apiKey}` } });
  return { ok: res.ok };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const defaultTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) };
