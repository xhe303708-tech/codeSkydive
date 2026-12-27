// Tiny static file server for the local video portal, with HTTP 206 Partial Content support so
// <video> seeking and playback work. Binds 127.0.0.1 only, port 0 (OS picks a free port).
import http from "node:http";
import fs from "node:fs";
import { join, resolve, normalize, extname } from "node:path";
import { pathToFileURL } from "node:url";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ogg": "video/ogg",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export function portalServer(rootDir) {
  const server = http.createServer((req, res) => {
    const raw = req.url || "/";
    const pathname = raw.split("?")[0].split("#")[0];
    let rel = decodeURIComponent(pathname);
    if (rel === "/" || rel === "") rel = "/index.html";
    const filePath = normalize(join(rootDir, rel));
    if (!filePath.startsWith(normalize(rootDir))) { res.writeHead(403); res.end(); return; }
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, { "content-type": "text/plain" }); res.end("not found"); return; }
      const type = MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
      const range = req.headers.range;
      if (range && /^bytes=\d*-\d*$/.test(range)) {
        const [startStr, endStr] = range.replace("bytes=", "").split("-");
        let start = startStr ? Number(startStr) : 0;
        let end = endStr ? Number(endStr) : st.size - 1;
        if (start >= st.size) { res.writeHead(416, { "content-range": `bytes */${st.size}` }); res.end(); return; }
        end = Math.min(end, st.size - 1);
        res.writeHead(206, {
          "content-type": type,
          "content-range": `bytes ${start}-${end}/${st.size}`,
          "accept-ranges": "bytes",
          "content-length": end - start + 1,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { "content-type": type, "content-length": st.size, "accept-ranges": "bytes" });
        fs.createReadStream(filePath).pipe(res);
      }
    });
  });
  return new Promise((ok) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      ok({ server, url: `http://127.0.0.1:${port}/`, port });
    });
  });
}

export function fileUrl(rel) { return pathToFileURL(rel).href; }
