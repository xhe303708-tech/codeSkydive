import { test } from "node:test";
import assert from "node:assert/strict";
import { hasCJK, speechLang, wordsLang } from "../src/agent/narrate.js";

test("the language follows the words, not the UI", () => {
  assert.equal(speechLang("打开计算器"), "zh-Hans");
  assert.equal(speechLang("打開計算機"), "zh-Hant");
  assert.equal(speechLang("open Calculator"), "en");
  assert.equal(speechLang("123", "zh-Hans"), "zh-Hans");
  assert.equal(speechLang("123", "fr"), "en");
  assert.equal(hasCJK("打开"), true);
  assert.equal(hasCJK("open"), false);
});

test("the final event's lang follows the words, so a Chinese instruction gets an all-Chinese card", () => {
  assert.deepEqual(wordsLang("圈出我鼠标在的这个位置。"), { lang: "zh-Hans" });
  assert.deepEqual(wordsLang("圈出這裡"), { lang: "zh-Hant" });
  assert.deepEqual(wordsLang("circle this"), { lang: "en" });
  assert.equal(wordsLang("123"), null);
});
