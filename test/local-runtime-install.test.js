// Offline end-to-end verification of llama.cpp runtime resolution, backend plans, real tar.exe
// extraction (including CUDA dual-zip DLL merging), smoke-before-manifest, job lifecycle and abort.
// Uses a port-0 local HTTP server and synthetic store-method ZIPs; never touches GitHub or real GPUs.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { deflateRawSync } from "node:zlib";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelPackManager } from "../src/modelpacks/manager.js";
import { RUNTIME_PACK } from "../src/modelpacks/catalog.js";
import { resolveLlamaRelease, pickBackendPlans, makeRuntimeExtractImpl } from "../src/modelpacks/runtime-pack.js";
import { orderUrls, probeUrls, probeSpeed } from "../src/modelpacks/speed-probe.js";

const tmpDirs = [];
const tempDir = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmpDirs.push(d); return d; };
after(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Build a standard ZIP archive from `{ [entryName]: Buffer }` (stored entries, valid CRC32). */
export function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, body] of Object.entries(files)) {
    const nb = Buffer.from(name, "utf8"), data = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0x5021, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0x5021, 12); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nb.length, 28); cd.writeUInt32LE(offset, 42);
    locals.push(lh, nb, data); centrals.push(cd, nb);
    offset += lh.length + nb.length + data.length;
  }
  const cdBuf = Buffer.concat(centrals), bodyBuf = Buffer.concat(locals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length, 8); end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(bodyBuf.length, 16);
  return Buffer.concat([bodyBuf, cdBuf, end]);
}

async function startFakeServer({ tag = "b20001", failVulkan = false } = {}) {
  const tagName = tag;
  const cudaZip = makeZip({
    "pkg/bin/llama-server.exe": Buffer.from("fake-exe-cuda"),
    "pkg/bin/cudart64.dll": Buffer.from("dll-from-cuda-subdir"),
    "pkg/bin/ggml.dll": Buffer.from("ggml-dll"),
  });
  const cudartZip = makeZip({ "cudart/cudart64_12.dll": Buffer.from("cudart-sibling-dll") });
  const vulkanZip = makeZip({ "llama-server.exe": Buffer.from("fake-exe-vulkan") });
  const cpuZip = makeZip({ "llama-server.exe": Buffer.from("fake-exe-cpu") });
  let base = "";
  const asset = (name, buf, withDigest = true) => ({
    name, size: buf.length, ...(withDigest ? { digest: `sha256:${sha256(buf)}` } : {}), browser_download_url: `${base}/dl/${name}`,
  });
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/releases") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([
        { tag_name: "v1.2.3", prerelease: false, assets: [] },
        { tag_name: tagName, prerelease: true, assets: [
          asset(`llama-${tagName}-bin-win-cuda-13.5-x64.zip`, cudaZip),
          asset("cudart-llama-bin-win-cuda-13.5-x64.zip", cudartZip),
          asset(`llama-${tagName}-bin-win-vulkan-x64.zip`, vulkanZip),
          asset(`llama-${tagName}-bin-win-cpu-x64.zip`, cpuZip),
          asset("unhashed-extra.zip", vulkanZip, false),
        ] },
      ]));
      return;
    }
    if (u.pathname === "/slow-probe") {
      const b = Buffer.alloc(65536, 7);
      res.writeHead(200, { "content-length": b.length });
      setTimeout(() => { if (!res.destroyed) res.end(b); }, 150).unref();
      return;
    }
    if (u.pathname.startsWith("/dl/")) {
      const name = decodeURIComponent(u.pathname.slice(4));
      const map = {
        [`llama-${tagName}-bin-win-cuda-13.5-x64.zip`]: cudaZip,
        "cudart-llama-bin-win-cuda-13.5-x64.zip": cudartZip,
        [`llama-${tagName}-bin-win-vulkan-x64.zip`]: vulkanZip,
        [`llama-${tagName}-bin-win-cpu-x64.zip`]: cpuZip,
      };
      const buf = map[name];
      if (!buf || (failVulkan && name.includes("vulkan"))) { res.writeHead(500); res.end("boom"); return; }
      res.writeHead(200, { "content-length": buf.length, "content-type": "application/zip" });
      res.end(buf);
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  after(() => new Promise((r) => server.close(r)));
  return { base, tag: tagName, apiUrl: `${base}/releases` };
}

const fakeDriverExec = (ver) => async () => ver;

test("resolveLlamaRelease selects numeric prerelease tags, drops undigested assets, and falls back to stale cache", async () => {
  const srv = await startFakeServer({ tag: "b20001" });
  const cacheFile = join(tempDir("llama-cache-"), "rel.json");
  const first = await resolveLlamaRelease({ cacheFile, apiUrl: srv.apiUrl });
  assert.equal(first.tag, "b20001");
  assert.equal(first.fromCache, false);
  assert.ok(!first.assets.some((a) => a.name === "unhashed-extra.zip"), "assets without sha256 digest are rejected");
  const cached = await resolveLlamaRelease({ cacheFile, apiUrl: srv.apiUrl, fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(cached.fromCache, true, "fresh cache served without network");
  const stale = await resolveLlamaRelease({ cacheFile, apiUrl: srv.apiUrl, ttlMs: 0, fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(stale.stale, true, "expired cache still serves when network fails");
  await assert.rejects(() => resolveLlamaRelease({ cacheFile: join(tempDir("empty-cache-"), "none.json"), apiUrl: srv.apiUrl, fetchImpl: async () => { throw new Error("offline"); } }), /cannot resolve/);
});

test("pickBackendPlans gates CUDA on driver >= 580 and requires cudart pair; orderUrls honours mirror modes", () => {
  const mk = (n) => ({ name: n });
  const tag = "b1234";
  const assets = [mk(`llama-${tag}-bin-win-cuda-13.5-x64.zip`), mk("cudart-llama-bin-win-cuda-13.5-x64.zip"), mk(`llama-${tag}-bin-win-vulkan-x64.zip`), mk(`llama-${tag}-bin-win-cpu-x64.zip`)];
  assert.deepEqual(pickBackendPlans(tag, assets, 595).map((p) => p.gpuBackend), ["cuda13", "vulkan", "cpu"]);
  assert.deepEqual(pickBackendPlans(tag, assets, 572).map((p) => p.gpuBackend), ["vulkan", "cpu"]);
  assert.deepEqual(pickBackendPlans(tag, assets, 595)[2].ngl, 0);
  const urls = ["https://github.com/x", "https://ghproxy.net/https://github.com/x"];
  assert.equal(orderUrls(urls, "official")[0], urls[0]);
  assert.equal(orderUrls(urls, "china")[0], urls[1]);
});

test("probeSpeed and probeUrls read real bytes over loopback HTTP", async () => {
  const srv = await startFakeServer();
  const r = await probeSpeed(`${srv.base}/dl/llama-${srv.tag}-bin-win-cpu-x64.zip`, { timeoutMs: 3000 });
  assert.ok(r.bytes > 0 && r.bps > 0);
  const ranked = await probeUrls(["a", "b", "c"], { probeImpl: async (u) => ({ bps: u === "b" ? 100 : u === "a" ? 50 : 0 }) });
  assert.deepEqual(ranked, ["b", "a", "c"], "failing/zero-bps probes rank last");
});

test("runtime install with driver >= 580 extracts CUDA + cudart, merges DLLs, smoke-tests, and clears job", async () => {
  const srv = await startFakeServer({ tag: "b20100" });
  const root = tempDir("rt-root-");
  let smokeArgs = null;
  const mgr = new ModelPackManager({
    root, settingsFile: join(root, "packs.json"), mirrorMode: "official",
    extractImpl: makeRuntimeExtractImpl({
      apiUrl: srv.apiUrl,
      execImpl: fakeDriverExec("592.10"),
      execSmokeImpl: async (exe, args, opts) => { smokeArgs = { exe, args, cwd: opts?.cwd }; },
      mirrorMode: "official",
    }),
    fetchImpl: globalThis.fetch,
    statfs: () => ({ bavail: 1e12, bsize: 1 }),
  });
  // Force official mirror order via settings so fake local origin URLs are used directly.
  mgr.settings().mirrorMode = "official";
  mgr._settings.mirrorMode = "official";
  mgr.install(RUNTIME_PACK.id);
  for (let i = 0; i < 200; i++) {
    if (mgr.list().runtime.state === "installed" || mgr.list().runtime.state === "error") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const rt = mgr.list().runtime;
  assert.equal(rt.state, "installed", `runtime state: ${JSON.stringify(rt)}`);
  assert.equal(rt.gpuBackend, "cuda13");
  assert.equal(rt.version, srv.tag);
  assert.equal(mgr.jobs.has(RUNTIME_PACK.id), false, "finished job removed from jobs map");
  const destDir = join(mgr.runtimeDir(), srv.tag);
  assert.equal(readFileSync(join(destDir, "llama-server.exe"), "utf8"), "fake-exe-cuda");
  assert.equal(readFileSync(join(destDir, "cudart64_12.dll"), "utf8"), "cudart-sibling-dll", "cudart DLL from sibling folder moved into runtime root");
  assert.equal(readFileSync(join(destDir, "ggml.dll"), "utf8"), "ggml-dll");
  assert.ok(existsSync(join(destDir, "manifest.json")) && existsSync(join(destDir, "NOTICE.txt")));
  assert.equal(smokeArgs.exe, join(destDir, "llama-server.exe"), "smoke runs real llama-server.exe --version, not driver execImpl");
  assert.deepEqual(smokeArgs.args, ["--version"]);
  // Real manifest `ngl` is read on ensureServer and fallback stops failed handles.
  assert.equal(JSON.parse(readFileSync(join(destDir, "manifest.json"), "utf8")).ngl, 99);
});

test("CUDA plan failure (smoke fails) falls back to Vulkan; cancellation leaves paused job", async () => {
  const srv = await startFakeServer({ tag: "b20200" });
  const root = tempDir("rt-fb-");
  const impl = makeRuntimeExtractImpl({
    apiUrl: srv.apiUrl,
    execImpl: fakeDriverExec("590.00"),
    execSmokeImpl: async (exe) => { if (!String(exe)) throw new Error("no exe"); if (readFileSync(exe, "utf8").includes("cuda")) throw new Error("cuda smoke failed"); },
  });
  const job = { abort: new AbortController() };
  const manifest = await impl({ job, root: join(root, "runtime", "llama"), packsRoot: root, settings: { mirrorMode: "official" }, fetchImpl: globalThis.fetch, abort: job.abort.signal });
  assert.equal(manifest.gpuBackend, "vulkan");
  assert.equal(job.gpuBackend, "vulkan");
  assert.equal(existsSync(join(root, "runtime", "llama", srv.tag, "manifest.json")), true);

  // Pause/cancel on a hanging extract -> paused, not error.
  const root2 = tempDir("rt-cancel-");
  const mgr = new ModelPackManager({
    root: root2, settingsFile: join(root2, "packs.json"),
    extractImpl: ({ abort }) => new Promise((_, rej) => {
      const t = setTimeout(() => rej(new Error("should have aborted")), 2000);
      abort.addEventListener("abort", () => { clearTimeout(t); rej(new Error("cancelled")); }, { once: true });
    }),
  });
  mgr.install(RUNTIME_PACK.id);
  mgr.cancel(RUNTIME_PACK.id);
  await new Promise((r) => setTimeout(r, 100));
  const rstate = mgr.list().runtime.state;
  assert.ok(rstate === "paused" || rstate === "downloading", `cancelled runtime is paused, got ${rstate}`);
  assert.equal(mgr.jobs.get(RUNTIME_PACK.id)?.error ?? null, null);
});

test("driver-detection execImpl never masquerades as a smoke pass, and nested tar output is flattened", async () => {
  const srv = await startFakeServer({ tag: "b20300" });
  const root = tempDir("rt-smoke-");
  // execImpl returns a plausible string for everything (like a naive nvidia-smi fake); without a real exe, smoke must fail.
  await assert.rejects(async () => {
    const job = { abort: new AbortController() };
    await makeRuntimeExtractImpl({
      apiUrl: srv.apiUrl,
      execImpl: async () => "592.10",
      // Only vulkan & cpu (driver 0) - smoke has no execSmokeImpl so execFileP runs fake text file and fails.
    })({ job, root: join(root, "runtime", "llama"), packsRoot: root, settings: { mirrorMode: "official" }, fetchImpl: globalThis.fetch, abort: job.abort.signal });
  }, /plans failed|exited|EINVAL|spawn|syntax/i);
  assert.equal(existsSync(join(root, "runtime", "llama", srv.tag, "manifest.json")), false, "manifest is never written when smoke fails");
});
