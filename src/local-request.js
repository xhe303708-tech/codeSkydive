// Host/Origin guard for the local service. A loopback bind alone is not enough: a web page can
// make its own domain resolve to 127.0.0.1 (DNS rebinding) and then reach the HTTP API as if it
// were local. Browsers cannot forge Host, so requiring a loopback Host closes that path; Origin is
// checked too unless it is absent (native clients) or a loopback origin.
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const BAD_HOST = /[\\/@?#\s]/;

function hostname(header) {
  if (typeof header !== "string") return null;
  const raw = header.trim();
  if (!raw || BAD_HOST.test(raw)) return null;
  try {
    return new URL(`http://${raw}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch { return null; }
}

export function isLoopbackHost(header) {
  const host = hostname(header);
  return !!host && LOOPBACK.has(host);
}

// A request with no Origin is a native/local client. A browser Origin must itself be loopback.
export function isLoopbackOrigin(origin) {
  if (origin == null) return true;
  if (typeof origin !== "string") return false;
  try {
    const url = new URL(origin);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return false;
    return LOOPBACK.has(url.hostname.toLowerCase().replace(/\.$/, ""));
  } catch { return false; }
}
