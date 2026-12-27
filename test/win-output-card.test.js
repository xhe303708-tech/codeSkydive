// Static source contracts for the Windows result card's window bounds. The UI itself is built by the WinUI
// project; these checks guard the two causes of the expanded card's right side being cut off (window max
// width smaller than the expanded card, and an opaque window surface showing around the card).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const win = (file) => readFileSync(new URL(`../app-win/src/codeSkydive.Win/CommandBar/${file}`, import.meta.url), "utf8");

test("result card window max width stays in sync with the expanded card width", () => {
  const card = win("OutputCard.cs");
  const window = win("OutputFloat.cs");
  assert.match(card, /public const double MaxCardWidth = 420;/);
  assert.match(card, /cardHost\.Width = open \? MaxCardWidth : double\.NaN;/);
  assert.match(window, /const double MaxCardDip = OutputCard\.MaxCardWidth;/);
  assert.doesNotMatch(window, /const double MaxCardDip = 330;/, "330 DIP clipped the 420 DIP expanded card and its header buttons");
});

test("result card window is clipped to its rounded card so no dark backing box can show", () => {
  const window = win("OutputFloat.cs");
  const region = win("OutputFloat.Region.cs");
  assert.match(window, /readonly Window window; readonly ClearBackdrop clearBackdrop = new\(\);/);
  assert.match(window, /SystemBackdrop = clearBackdrop/);
  const calls = (window + win("OutputFloat.Bar.cs")).match(/ApplyCardRegion\(/g) ?? [];
  assert.ok(calls.length >= 5, "region is refreshed on every show/resize/move path");
  assert.match(region, /CreateRoundRectRgn\(left, top, right \+ 1, bottom \+ 1, radius \* 2, radius \* 2\)/);
  assert.match(region, /SetWindowRgn\(hwnd, rgn, true\)/);
  assert.match(region, /DeleteObject\(rgn\)/);
  assert.match(win("HudWin32.cs"), /CreateRoundRectRgn\(/);
});

test("the result card always shows a fold chevron and lets the user click it/card to fold", () => {
  const card = win("OutputCard.cs");
  assert.match(card, /chevron\.Visibility = Visibility\.Visible/);
  assert.doesNotMatch(card, /chevron\.Visibility = model\.Phase == HudPhase\.Running/);
  assert.match(card, /chevronBtn = ControlPalette\.CreateBareButton\(\)/);
  assert.match(card, /if \(tap is not null\) this\.onToggleExpand\(\);/);
  assert.match(card, /cardHost\.AddHandler\(PointerReleasedEvent, new PointerEventHandler\(\(_, _\) => OnCardPointerReleased\(\)\), true\)/);
  assert.match(win("OutputCard.HitTest.cs"), /static bool OverText\(DependencyObject\? node\)/);
});

test("the result card animates entrance, expand/collapse and dismissal without exposing window gaps", () => {
  const window = win("OutputFloat.cs");
  const motion = win("OutputFloat.Motion.cs");
  assert.match(motion, /void PlayAppearMotion\(\)/);
  assert.match(motion, /void PlayLayoutMotion\(bool opening\)/);
  assert.match(motion, /void BeginVanish\(\)/);
  assert.match(motion, /void FadeFrame\(double value\)/);
  assert.match(window, /expiry\.Arm\(\);\s+PlayAppearMotion\(\);\s+QueueResize\(\);/s);
  assert.match(window, /ResizeForContent\(\); PlayLayoutMotion\(model\.OutputOpen\);/);
  assert.match(window, /BeginVanish\(\);/);
  assert.match(window, /expiry = new OutputExpiry\([\s\S]*?FadeFrame\);/);
});

test("the result card shows the user's original instruction above the answer", () => {
  const card = win("OutputCard.cs");
  const prompt = win("OutputCard.Prompt.cs");
  const model = win("HudModel.cs");
  const promptModel = win("HudModel.Prompt.cs");
  assert.match(card, /InitPrompt\(bodyStack\);\s+bodyStack\.Children\.Add\(headerRow\);/);
  assert.match(card, /UpdatePrompt\(model\);/);
  assert.match(prompt, /bodyStack\.Children\.Add\(promptText\)/);
  assert.match(prompt, /Loc\.Format\("Output_Prompt", prompt\)/);
  assert.match(prompt, /MaxLines = 2/);
  assert.match(prompt, /Visibility = Visibility\.Collapsed/);
  assert.match(promptModel, /public string\? LastInstruction \{ get; private set; \}/);
  assert.match(model, /LastInstruction = instruction;/);
  assert.ok((model.match(/LastInstruction = null;/g) ?? []).length >= 2, "new-task and dismiss both clear the prompt");
  for (const language of ["en-US", "zh-Hans", "zh-Hant"]) {
    const table = readFileSync(new URL(`../app-win/src/codeSkydive.Win/Strings/${language}/Resources.resw`, import.meta.url), "utf8");
    assert.match(table, /name="Output_Prompt"/, language);
  }
});

test("result card motion is GPU-composited and never moves the native window per frame", () => {
  const motion = win("OutputFloat.Motion.cs");
  assert.match(motion, /Storyboard/);
  assert.match(motion, /Storyboard\.SetTarget\(animation, contentHost\)/);
  assert.match(motion, /SetTargetProperty\(animation, "Opacity"\)/);
  assert.doesNotMatch(motion, /\.SetWindowPos\(|DispatcherQueueTimer|SetWindowY/);
});
