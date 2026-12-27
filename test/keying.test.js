import { test } from "node:test";
import assert from "node:assert/strict";
import { Runtime } from "../src/tools.js";

const tick = (ms = 15) => new Promise((ok) => setTimeout(ok, ms));
const gate = () => {
  let open;
  const p = new Promise((ok) => { open = ok; });
  return { p, open };
};
const runtime = (x) => new Runtime({ pollMs: 1 }, { executor: x, vision: {}, log() {} });

test("lane keys for different apps resolve concurrently", async () => {
  const started = [];
  const waiters = {};
  const x = {
    concurrent: true,
    laneKey(app) { started.push(app); return new Promise((ok) => { waiters[app] = ok; }); },
  };
  const rt = runtime(x);
  const a = rt.run(async () => "a", { app: "Alpha", reset: false });
  const b = rt.run(async () => "b", { app: "Beta", reset: false });
  await tick();
  assert.deepEqual(started.sort(), ["Alpha", "Beta"], "the second key lookup starts before the first finishes");
  waiters.Alpha("pid:1");
  waiters.Beta("pid:2");
  assert.deepEqual(await Promise.all([a, b]), ["a", "b"]);
});

test("equal app names share one in-flight key lookup and keep their lane order", async () => {
  let lookups = 0;
  let release;
  const key = new Promise((ok) => { release = ok; });
  const g = gate();
  const order = [];
  const x = {
    concurrent: true,
    laneKey() { lookups++; return key; },
  };
  const rt = runtime(x);
  const first = rt.run(async () => { order.push("first start"); await g.p; order.push("first end"); }, { app: "Calc", reset: false });
  const second = rt.run(async () => { order.push("second"); }, { app: "calc", reset: false });
  await tick();
  assert.equal(lookups, 1, "the second request joins the first lookup");
  release("pid:7");
  await tick();
  assert.deepEqual(order, ["first start"]);
  g.open();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first start", "first end", "second"]);
});
