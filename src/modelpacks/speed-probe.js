// URL ordering and fast speed probing for model-pack downloads (contract v2 §4 `mirrorMode`).
// `official` puts origin URLs first, `china` puts mirrors first, and `auto` measures real download
// throughput (first 1 MB, 3 s budget) so unreachable/slow origins lose to working mirrors.

const MIRROR_HOSTS = /(^|\.)(hf-mirror\.com|modelscope\.cn|ghproxy\.net|gh-proxy\.com)$/i;

const isMirror = (url) => {
  try { return MIRROR_HOSTS.test(new URL(url).host); } catch { return false; }
};

/** Stable ordering by policy: `official` origin-first, `china` mirror-first, `auto` unchanged. */
export function orderUrls(urls, mirrorMode = "auto") {
  const list = [...(urls ?? [])];
  if (mirrorMode === "official") return [...list.filter((u) => !isMirror(u)), ...list.filter((u) => isMirror(u))];
  if (mirrorMode === "china") return [...list.filter((u) => isMirror(u)), ...list.filter((u) => !isMirror(u))];
  return list;
}

/** Download at most `maxBytes` from `url` and return `{ url, bps, bytes }`. Always aborts the stream. */
export async function probeSpeed(url, { fetchImpl = globalThis.fetch, timeoutMs = 3000, maxBytes = 1024 * 1024 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = Date.now();
  let reader = null;
  try {
    const res = await fetchImpl(url, {
      method: "GET", redirect: "follow", signal: controller.signal,
      headers: { range: `bytes=0-${maxBytes - 1}`, "user-agent": "codeSkydive-modelpacks" },
    });
    if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
    let bytes = 0;
    if (res.body?.getReader) {
      reader = res.body.getReader();
      while (bytes < maxBytes) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value?.byteLength ?? value?.length ?? 0;
      }
    } else if (res.body) {
      for await (const chunk of res.body) {
        bytes += chunk?.length ?? chunk?.byteLength ?? 0;
        if (bytes >= maxBytes) break;
      }
    } else if (res.arrayBuffer) {
      const b = Buffer.from(await res.arrayBuffer());
      bytes = Math.min(b.length, maxBytes);
    }
    if (!bytes) throw new Error("empty probe response");
    const elapsedSec = Math.max(0.01, (Date.now() - start) / 1000);
    return { url, bps: bytes / elapsedSec, bytes };
  } finally {
    clearTimeout(timer);
    try { void reader?.cancel?.().catch(() => {}); } catch { /* ignore */ }
    controller.abort();
  }
}

/** Probe every URL concurrently and sort fastest first; failed probes rank last in input order. */
export async function probeUrls(urls, { fetchImpl = globalThis.fetch, timeoutMs = 3000, probeImpl = null } = {}) {
  const list = [...(urls ?? [])];
  if (list.length <= 1) return list;
  const probe = probeImpl ?? probeSpeed;
  const measured = await Promise.all(list.map(async (url, index) => {
    try {
      const r = await probe(url, { fetchImpl, timeoutMs });
      return { url, index, bps: Number(r?.bps) || 0 };
    } catch {
      return { url, index, bps: 0 };
    }
  }));
  measured.sort((a, b) => (b.bps - a.bps) || (a.index - b.index));
  return measured.map((m) => m.url);
}
