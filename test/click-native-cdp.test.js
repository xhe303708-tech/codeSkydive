// Offline CDP bridge tests: the PowerShell/WMI port probe must never block input, non-browser apps
// never spawn it, hidden page targets are skipped, and a tab that goes hidden before dispatch
// makes the bridge return null so the native helper route handles the action instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { CdpBridge } from "../src/executor/cdp.js";

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function startMockCdp(pages) {
  const seen = [];
  const server = createServer((req, res) => {
    if (req.url === "/json/list") {
      const { port } = server.address();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(pages.map((p, i) => ({
        type: "page", id: `p${i}`, title: p.path,
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}${p.path}`,
      }))));
      return;
    }
    res.writeHead(404).end();
  });
  server.on("upgrade", (req, sock) => {
    const page = pages.find((p) => p.path === req.url);
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 6) {
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 8) return; len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        buf = buf.subarray(off + 4 + len);
        const msg = JSON.parse(payload.toString("utf8"));
        seen.push({ page: page.path, method: msg.method, params: msg.params });
        let value = {};
        if (msg.method === "Runtime.evaluate") {
          const expr = msg.params?.expression ?? "";
          if (expr.includes("devicePixelRatio")) value = 1;
          else if (expr.includes("outerWidth")) value = { left: 0, top: 0, width: 800, height: 600, visible: page.visible };
          else value = page.visible;
        }
        const out = Buffer.from(JSON.stringify({ id: msg.id, result: { result: { value } } }));
        const head = out.length < 126 ? Buffer.from([0x81, out.length]) : Buffer.from([0x81, 126, out.length >> 8, out.length & 255]);
        try { sock.write(Buffer.concat([head, out])); } catch { /* closed */ }
      }
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ server, port: server.address().port, seen })));
}

test("resolvePort never awaits the slow WMI/PowerShell probe; its answer enriches the next action", async () => {
  const gate = deferred();
  let probes = 0;
  const cdp = new CdpBridge(() => {}, {
    ports: {},
    httpJson: async () => { throw new Error("no devtools"); },
    probePort: async () => { probes += 1; return gate.promise; },
  });
  const t0 = Date.now();
  assert.equal(await cdp.resolvePort("opera.exe"), null);
  assert.ok(Date.now() - t0 < 150, "resolvePort returned without waiting for the probe");
  assert.equal(probes, 1);
  assert.equal(await cdp.resolvePort("opera.exe"), null);
  assert.equal(probes, 1, "one background probe per negative TTL window");
  gate.resolve(9333);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(await cdp.resolvePort("opera.exe"), 9333, "probe answer used by the next call");
  assert.equal(probes, 1);
});

test("non-browser apps never spawn the WMI probe", async () => {
  let probes = 0;
  const cdp = new CdpBridge(() => {}, {
    ports: {},
    probePort: async () => { probes += 1; return 9444; },
    httpJson: async () => { throw new Error("no devtools"); },
  });
  for (const app of ["notepad.exe", "CalculatorApp.exe", "code.exe"]) {
    const t0 = Date.now();
    assert.equal(await cdp.resolvePort(app), null);
    assert.ok(Date.now() - t0 < 100, `${app} resolved without probing`);
  }
  assert.equal(probes, 0);
  assert.equal(cdp.probing.size, 0);
});

test("hidden page targets are skipped in favour of the visible tab", async () => {
  const pages = [{ path: "/hidden", visible: false }, { path: "/visible", visible: true }];
  const { server, port, seen } = await startMockCdp(pages);
  const cdp = new CdpBridge(() => {}, { ports: { "msedge.exe": port } });
  try {
    const r = await cdp.tryOp("click", { app: "msedge.exe", target: [100, 100] });
    assert.deepEqual(r, { ok: true, via: "cdp" });
    const presses = seen.filter((m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mousePressed");
    assert.equal(presses.length, 1);
    assert.equal(presses[0].page, "/visible", "the hidden tab never receives input");
    assert.equal(presses[0].params.x, 100);
  } finally {
    cdp.close();
    server.close();
  }
});

test("all-hidden page targets fall back to native input instead of clicking invisibly", async () => {
  const { server, port, seen } = await startMockCdp([{ path: "/h1", visible: false }, { path: "/h2", visible: false }]);
  const cdp = new CdpBridge(() => {}, { ports: { "msedge.exe": port } });
  try {
    const r = await cdp.tryOp("click", { app: "msedge.exe", target: [100, 100] });
    assert.equal(r, null);
    assert.equal(seen.filter((m) => m.method === "Input.dispatchMouseEvent").length, 0);
  } finally {
    cdp.close();
    server.close();
  }
});

test("a tab that becomes hidden before dispatch falls back without sending the click", async () => {
  const page = { path: "/tab", visible: true };
  const { server, port, seen } = await startMockCdp([page]);
  const cdp = new CdpBridge(() => {}, { ports: { "msedge.exe": port } });
  try {
    assert.deepEqual(await cdp.tryOp("click", { app: "msedge.exe", target: [10, 20] }), { ok: true, via: "cdp" });
    const before = seen.filter((m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mousePressed").length;
    assert.equal(before, 1);
    page.visible = false;
    assert.equal(await cdp.tryOp("click", { app: "msedge.exe", target: [10, 20] }), null);
    const after = seen.filter((m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mousePressed").length;
    assert.equal(after, before, "no mousePressed was dispatched to the hidden tab");
  } finally {
    cdp.close();
    server.close();
  }
});
