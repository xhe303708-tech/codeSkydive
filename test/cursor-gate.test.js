import { test } from "node:test";
import assert from "node:assert/strict";
import {
  openCursorClient, closeCursorClient, cursorAvailable, cursorId, waitCursor, ackCursor,
} from "../src/agent/cursor-gate.js";

test("a pointer waits for the HUD animator only while a cursor client is connected", async () => {
  assert.equal(cursorAvailable(), false);
  assert.equal(await waitCursor("no-client", 10), false);
  openCursorClient();
  try {
    assert.equal(cursorAvailable(), true);
    const id = cursorId();
    let resolved = false;
    const pending = waitCursor(id, 1000).then((value) => { resolved = true; return value; });
    await new Promise((ok) => setTimeout(ok, 10));
    assert.equal(resolved, false, "input stays behind the pointer animation");
    assert.equal(ackCursor(id), true);
    assert.equal(await pending, true);
    assert.equal(ackCursor(id), false, "an acknowledgement resolves one wait");
    assert.equal(await waitCursor("too-late", 10), false);
    assert.equal(ackCursor("too-late"), false);
  } finally {
    closeCursorClient();
  }
  assert.equal(cursorAvailable(), false);
});
