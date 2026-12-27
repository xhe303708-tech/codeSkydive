// A desktop shortcut launch is a person asking to see codeSkydive. It must not behave like the silent
// sign-in launch: the brand curtain plays, then the HUD/onboarding appears. These source contracts keep
// both halves of that split, the animation asset and the three shipped strings in place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const shell = read("app-win/src/codeSkydive.Win/Shell/ShellApp.cs");
const intro = read("app-win/src/codeSkydive.Win/Shell/LaunchIntroWindow.cs");
const art = read("app-win/src/codeSkydive.Win/Shell/LaunchIntroWindow.Art.cs");
const motion = read("app-win/src/codeSkydive.Win/Shell/LaunchIntroWindow.Motion.cs");
const startup = read("app-win/src/codeSkydive.Win/Shell/StartupRegistrar.cs");
const strings = ["en-US", "zh-Hans", "zh-Hant"]
  .map((lang) => read(`app-win/src/codeSkydive.Win/Strings/${lang}/Resources.resw`));

test("a plain shortcut launch plays the brand curtain, while sign-in startup stays background", () => {
  assert.match(shell, /PlayLaunchIntro\(\(\) => CommandBar\.ShowLaunch\(\)\)/);
  assert.match(shell, /PlayLaunchIntro\(\(\) => ShowOnboarding\(page: 0\)\)/);
  assert.doesNotMatch(shell, /PlayLaunchIntro\(ShowWhatsNew\)|WhatsNewFeed|ShowWhatsNew/);
  assert.match(shell, /private void PlayLaunchIntro\(Action after\)/);
  assert.match(shell, /_launchIntro\?\.Dispose\(\)/);
  assert.match(startup, /--background/);
  assert.match(shell, /if \(!background\) HandleActivation\(args, isStartup: true\);/);
});

test("the launch curtain uses a Material 3 Expressive tonal card instead of neon glass", () => {
  assert.match(intro, /SystemBackdrop = new ClearBackdrop\(\)/);
  assert.match(intro, /ConfigureFloatingWindow\(window, hwnd, noActivate: false\)/);
  assert.match(art, /UpdateCheck\.Current/);
  assert.match(intro, /BuildArt\(\)/);
  assert.match(art, /Assets", "codeSkydive\.png"/);
  assert.match(art, /codeSkydive\.png/);
  assert.match(art, /Launch_Starting/);
  assert.match(art, /ElementTheme\.Light/);
  assert.match(art, /new ThemeShadow\(\)/);
  assert.match(art, /CornerRadius = new CornerRadius\(36\)/);
  for (const source of [intro, art, motion]) {
    assert.doesNotMatch(source, /RadialGradientBrush|dotSpin|runnerShift|halo/);
  }
});

test("the opening has a Material expressive marquee: five capsules in a wave", () => {
  assert.match(intro, /readonly Storyboard entrance = new\(\);/);
  assert.match(intro, /readonly Storyboard marquee = new\(\);/);
  assert.match(intro, /readonly Storyboard outro = new\(\);/);
  assert.match(motion, /for \(var i = 0; i < pills\.Count; i\+\+\)/);
  assert.match(motion, /i \* 0\.10, pulse/);
  assert.match(motion, /RepeatBehavior = RepeatBehavior\.Forever/);
  assert.match(motion, /AutoReverse = true/);
  assert.match(motion, /AddLoop\(marquee, scale, "ScaleY"/);
  assert.match(motion, /AddLoop\(marquee, pills\[i\], "Opacity"/);
  assert.match(art, /palette\.Length/);
  assert.match(art, /new ScaleTransform \{ ScaleY = 0\.45 \}/);
  assert.match(intro, /SkydiveMotion\.Enabled/);
});

test("the tonal card's entrance scales and fades before the HUD hand-off", () => {
  assert.match(intro, /iconScale/);
  assert.match(motion, /ScaleX/);
  assert.match(motion, /ScaleY/);
  assert.match(motion, /Opacity/);
  assert.match(motion, /entrance\.Completed/);
  assert.match(motion, /HoldThenOutro/);
});

test("the launch curtain's copy ships in all three languages", () => {
  for (const resw of strings) assert.match(resw, /<data name="Launch_Starting" xml:space="preserve">/);
});
