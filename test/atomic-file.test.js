import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "../src/atomic-file.js";

test("atomic replacement replaces a file and leaves no temp file", () => {
  const dir = mkdtempSync(join(tmpdir(), "osd-atomic-"));
  const file = join(dir, "state.jsonl");
  writeFileSync(file, "old\n");
  writeFileAtomic(file, "new\n");
  assert.equal(readFileSync(file, "utf8"), "new\n");
  assert.deepEqual(readdirSync(dir), ["state.jsonl"]);
});

test("a failed atomic replacement keeps the old file and removes its temp", () => {
  const dir = mkdtempSync(join(tmpdir(), "osd-atomic-"));
  const target = join(dir, "target");
  mkdirSync(target);
  assert.throws(() => writeFileAtomic(target, "new\n"));
  assert.deepEqual(readdirSync(dir), ["target"]);
});
