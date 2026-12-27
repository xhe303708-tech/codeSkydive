import { test } from "node:test";
import assert from "node:assert/strict";
import { observeApp } from "../src/screentext.js";

// On Windows a medium-integrity helper cannot UIA-dump an elevated browser (UIPI `permission: elevated`),
// but non-UIA window pixel capture still works. observeApp must degrade to screenshot + keyboard/coord guidance
// instead of failing the observation completely, while non-elevated AX errors still propagate.

const fakePng = Buffer.from("fake-png-bytes");

test("elevated UIA failure falls back to screenshot observe with coordinate/key guidance", async () => {
  const png = fakePng;
  const x = {
    ax: async () => { const e = new Error("native ax: native ax: permission: elevated (msedge.exe)"); e.code = "ELEVATED_TARGET"; throw e; },
    frame: async () => png,
    screenText: async () => { throw new Error("ocr also blocked"); },
    lastBlank: () => false,
  };
  const r = await observeApp(x, { app: "msedge", screenshot: true });
  assert.equal(r.png, png);
  assert.equal(r.ax, "");
  assert.match(r.text, /Accessibility tree unavailable/);
  assert.match(r.text, /higher integrity/);
  assert.match(r.text, /x,y coordinate clicks or press_key/);
});

test("non-elevated AX error still rejects and is never masked by screenshot fallback", async () => {
  const x = {
    ax: async () => { throw new Error("native ax: unexpected boom"); },
    frame: async () => fakePng,
  };
  await assert.rejects(observeApp(x, { app: "Notepad", screenshot: true }), /unexpected boom/);
});

test("elevated UIA failure without frame capability still rejects", async () => {
  const x = { ax: async () => { throw new Error("permission: elevated (msedge.exe)"); } };
  await assert.rejects(observeApp(x, { app: "msedge", screenshot: true }), /permission: elevated/);
});

test("normal thin-AX screenText failure still propagates (unchanged non-elevated contract)", async () => {
  const x = {
    ax: async () => 'Window: "W"',
    frame: async () => fakePng,
    screenText: async () => { throw new Error("ocr engine fault"); },
  };
  await assert.rejects(observeApp(x, { app: "W", screenshot: true, ocr: true }), /ocr engine fault/);
});
