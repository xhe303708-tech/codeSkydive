import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LogFile, openLog } from "../src/logfile.js";
import { Runtime } from "../src/tools.js";

test("LogFile buffers lines and close writes them in order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "osd-logfile-"));
  const file = join(dir, "nested", "service.log");
  const sink = new LogFile(file, { flushMs: 60_000, maxLines: 100 });
  sink.write("one\n");
  sink.write("two\n");
  assert.equal(existsSync(file), false, "the lines wait in memory until a flush");
  await sink.close();
  assert.equal(readFileSync(file, "utf8"), "one\ntwo\n");
});

test("openLog is durable by default and buffering is opt-in", async () => {
  const dir = mkdtempSync(join(tmpdir(), "osd-logfile-"));
  const durableFile = join(dir, "durable.log");
  const durable = openLog(durableFile);
  durable("now");
  assert.match(readFileSync(durableFile, "utf8"), /now\n$/, "the default log is on disk before close");
  await durable.close();

  const bufferedFile = join(dir, "buffered.log");
  const buffered = openLog(bufferedFile, { flushMs: 60_000 });
  buffered("later");
  assert.equal(existsSync(bufferedFile), false, "the opt-in buffer waits");
  await buffered.close();
  assert.match(readFileSync(bufferedFile, "utf8"), /later\n$/);
});

test("openLog keeps the timestamp/pid preamble and the Runtime uses it by default", async () => {
  const dir = mkdtempSync(join(tmpdir(), "osd-logfile-"));
  const file = join(dir, "custom.log");
  const log = openLog(file);
  log("hello");
  await log.close();
  assert.match(readFileSync(file, "utf8"), /^\d{4}-\d{2}-\d{2}T\S+ \d+ hello\n$/m);

  const rt = new Runtime({ providers: [], pollMs: 1, logDir: dir }, { executor: {}, vision: {} });
  rt.log("from runtime");
  await rt.log.close();
  assert.match(readFileSync(join(dir, "codeskydive.log"), "utf8"), /^\d{4}-\d{2}-\d{2}T\S+ \d+ from runtime\n$/m);
});
