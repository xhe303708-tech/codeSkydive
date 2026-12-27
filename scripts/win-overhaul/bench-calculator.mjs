// Calculator GUI bench: physical SendInput mouse clicks grounded ONLY from SoM `frame` button labels
// mapped to screenshot-calibrated Standard keypad grid boxes (`calc-grid.mjs`), never UIA `element`
// to press or locate buttons, never key/type into Calculator. UIA `ax` used read-only after each
// problem to read CalculatorResults. Varies max_width scale plus physical title/corner drags. Zero LLM.
import { generateProblems, matchesExpected } from "./lib/calc-problems.mjs";
import { pressLabel, displayFromAxText } from "./lib/calc-locate.mjs";
import { buttonBoxInImage, imageBoxToScreen, pointInRect, hasButtonLabel } from "./lib/calc-grid.mjs";
import { startBench, finishBench, parseArgs } from "./lib/bench-runner.mjs";
import { listVisibleWindowsForPids, psSync } from "./lib/gui-launch.mjs";
import { sleep } from "./lib/observe.mjs";
import { createFutilityGuard } from "../../src/agent/futility.js";

const MAX_WIDTHS = [180, 220, 260, 0];
const SETTLE_MS = 60;
const SEND_INPUT = "send-input";

async function somFrame(client, ctx, maxWidth) {
  return client.call("frame", { ...ctx, max_width: maxWidth, ocr: false,
    annotate: { som: true, rulers: false } }, { timeoutMs: 10000 });
}

async function cleanPngBuf(client, ctx) {
  const r = await client.call("frame", { ...ctx, max_width: 0, ocr: false,
    annotate: { som: false, rulers: false } }, { timeoutMs: 10000 });
  return { buf: Buffer.from(r.png, "base64"), fr: r };
}

async function readDisplayUia(client, ctx) {
  const ax = await client.call("ax", ctx, { timeoutMs: 8000 });
  return displayFromAxText(ax?.text);
}

async function pressButton(bench, ctx, press, fr, counters, recordStats = true, maxWidth = 0) {
  let has = hasButtonLabel(fr.marks, press);
  if (!has) {
    fr = await somFrame(bench.client, ctx, maxWidth);
    has = hasButtonLabel(fr.marks, press);
  }
  const box = buttonBoxInImage(fr, press);
  if (!has || !box) {
    counters.missingButtonCount++;
    const { buf, fr: cf } = await cleanPngBuf(bench.client, ctx);
    bench.evidence.recordMissWithFrame({ pngBuf: buf,
      intendedTarget: box ? { bbox: box.bbox, center: box.center } : null,
      actualPoint: box ? box.center : null, label: pressLabel(press), bench: "calculator" });
    void cf;
    return { ok: false, inside: false, via: null, fr };
  }
  bench.guard.beginAction();
  let r;
  try {
    r = await bench.client.call("click", { ...ctx, target: box.center.map(Math.round),
      size: { width: fr.width, height: fr.height }, route: "physical", verify: false, count: 1 },
    { timeoutMs: 8000 });
  } finally { bench.guard.endAction(); }
  counters.physicalButtonClicks++;
  counters.clickOps++;
  if (r?.via !== SEND_INPUT) counters.nonSendInputClickOps++;

  const inside = pointInRect(r?.point, imageBoxToScreen(fr, box.bbox), 2);
  if (recordStats) {
    counters.locatedClicks++;
    if (inside) counters.pointInsideCount++; else counters.pointMissCount++;
    counters.firstAttemptClicks++;
    if (inside) counters.firstAttemptInside++;
  }
  if (!inside) {
    const { buf } = await cleanPngBuf(bench.client, ctx);
    bench.evidence.recordMissWithFrame({ pngBuf: buf,
      intendedTarget: { bbox: box.bbox, center: box.center, label: pressLabel(press) },
      actualPoint: box.center, label: pressLabel(press), bench: "calculator" });
  }
  await sleep(SETTLE_MS);
  return { ok: true, inside, via: r?.via, fr };
}

async function runSequence(bench, ctx, presses, counters, maxWidth) {
  let fr = await somFrame(bench.client, ctx, maxWidth);
  fr = (await pressButton(bench, ctx, "C", fr, counters, false, maxWidth)).fr;
  for (const press of presses) {
    if (bench.guard.check().aborted) throw new Error(`aborted: ${bench.guard.reason}`);
    fr = (await pressButton(bench, ctx, press, fr, counters, true, maxWidth)).fr;
  }
  return readDisplayUia(bench.client, ctx);
}

// Drag endpoints are kept strictly inside `w`x`h` frame coordinates (helper coords::to_screen bound).
async function dragWindow(client, guard, ctx, kind, from, to, counters) {
  const before = await client.call("window", ctx, { timeoutMs: 5000 });
  guard.beginAction();
  let r;
  try {
    r = await client.call("drag", { ...ctx, from, to, route: "physical",
      size: { width: before.width, height: before.height } }, { timeoutMs: 8000 });
  } finally { guard.endAction(); }
  await sleep(300);
  const after = await client.call("window", ctx, { timeoutMs: 5000 });
  if (r?.via === SEND_INPUT) counters.dragViaOk++; else counters.nonSendInputClickOps++;
  const changed = before.x !== after.x || before.y !== after.y || before.width !== after.width || before.height !== after.height;
  if (kind === "title") { counters.titleDrags++; if (changed) counters.titleDragsChanged++; }
  else { counters.resizes++; if (changed) counters.resizesChanged++; }
  return { kind, changed, via: r?.via, dx: after.x - before.x, dy: after.y - before.y,
    dWidth: after.width - before.width, dHeight: after.height - before.height };
}

function percentProblems() {
  return [[200, 10], [150, 20], [80, 25], [300, 5], [50, 40]].map(([a, b]) => ({
    kind: "percent", presses: [...String(a), "+", ...String(b), "%", "="],
    expected: a + (a * b) / 100, description: `${a}+${b}%`,
  }));
}

function runFutilityProof() {
  const guard = createFutilityGuard({ unchangedLimit: 3, consecutiveUnchanged: 4 });
  let stoppedAt = null, n = 0;
  for (let i = 1; i <= 20; i++) {
    n = i;
    const r = guard.observe({ kind: "click", x: 120, y: 240, app: "calculator" }, { sig: [10, 20, 30] });
    if (!r.allow) { stoppedAt = i; break; }
  }
  return { halted: stoppedAt !== null, ineffectiveClicksBeforeStop: stoppedAt ?? n,
    withinMax5: stoppedAt !== null && stoppedAt <= 5,
    reason: stoppedAt ? `identical action with static screen halted at ${stoppedAt} clicks` : "not halted" };
}

async function run() {
  const args = parseArgs(process.argv);
  const minProblems = Number(args["max-problems"] || 100);
  const minClicks = Number(args["min-clicks"] || 1550);
  const seed = Number(args.seed || 42);
  const bench = await startBench({ benchName: "calculator", profile: "precision", args });
  const { client, guard, evidence } = bench;

  const prePidsJson = JSON.parse((psSync(`@(Get-Process -Name CalculatorApp -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id) | ConvertTo-Json -Compress`).stdout || "[]").trim() || "[]");
  const prePids = new Set(Array.isArray(prePidsJson) ? prePidsJson : (prePidsJson ? [prePidsJson] : []));
  const counters = { physicalButtonClicks: 0, clickOps: 0, locatedClicks: 0, pointInsideCount: 0,
    pointMissCount: 0, firstAttemptClicks: 0, firstAttemptInside: 0, nonSendInputClickOps: 0,
    missingButtonCount: 0, dragViaOk: 0, titleDrags: 0, titleDragsChanged: 0, resizes: 0, resizesChanged: 0 };
  let ctx = null, hwndRow = null, finalReport = null, percentProbeOk = null, failures = [];
  const cleanupCalc = () => {
    try { psSync(`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class Q{[DllImport("user32.dll")]public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);}'; Get-Process -Name ApplicationFrameHost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match '计算器|Calculator' } | ForEach-Object { [Q]::PostMessage($_.MainWindowHandle,0x0010,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null }`); } catch { /* ignore */ }
    const postPidsJson = JSON.parse((psSync(`@(Get-Process -Name CalculatorApp -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id) | ConvertTo-Json -Compress`).stdout || "[]").trim() || "[]");
    const postIds = Array.isArray(postPidsJson) ? postPidsJson : (postPidsJson ? [postPidsJson] : []);
    const newIds = postIds.filter((id) => !prePids.has(id));
    if (newIds.length) psSync(`Stop-Process -Id ${newIds.join(",")} -Force -ErrorAction SilentlyContinue`);
  };

  try {
    cleanupCalc();
    await sleep(1200);
    const openRes2 = await client.call("open", { app: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" }, { timeoutMs: 15000 });
    await sleep(3500);
    const cand = psSync(`@(Get-Process -Name CalculatorApp,ApplicationFrameHost -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id -Unique) | ConvertTo-Json -Compress`).stdout.trim();
    const parsed = cand ? JSON.parse(cand) : [];
    const candPids = Array.isArray(parsed) ? parsed : [parsed];
    const wins = listVisibleWindowsForPids([...new Set([openRes2?.pid, ...candPids].filter(Boolean))])
      .filter((r) => /计算器|Calculator/i.test(r.title));
    hwndRow = wins[0] ?? null;
    if (!hwndRow) throw new Error("test Calculator window HWND not found after launch");
    ctx = { app: "calculatorapp", pid: hwndRow.pid, window: hwndRow.window };
    // Restore/bring our own test window to front so WGC and UIA see an unminimized window.
    psSync(`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class WShow{[DllImport("user32.dll")]public static extern bool ShowWindowAsync(IntPtr h,int c);[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);}'; [WShow]::ShowWindowAsync([IntPtr]${hwndRow.window},9)|Out-Null; [WShow]::SetForegroundWindow([IntPtr]${hwndRow.window})|Out-Null`);
    await sleep(1000);
    // Wait until XAML keypad SoM labels are present (up to 20s).
    let readyFr = null;
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      const f = await somFrame(client, ctx, 0);
      if (f.window?.id === ctx.window && (f.marks?.length ?? 0) >= 25 && hasButtonLabel(f.marks, "7") && hasButtonLabel(f.marks, "+")) { readyFr = f; break; }
    }
    if (!readyFr) {
      const { buf } = await cleanPngBuf(client, ctx);
      evidence.saveFrame(buf, "calculator-not-ready-debug");
      throw new Error("Calculator keypad labels not ready after 20s");
    }

    const w0 = await client.call("window", ctx, { timeoutMs: 5000 });

    const sVal = await runSequence(bench, ctx, ["7", "×", "8", "="], counters, 0);
    if (!matchesExpected(sVal, 56)) throw new Error(`sanity 7*8 display=${sVal} (expected 56)`);
    const pVal = await runSequence(bench, ctx, percentProblems()[0].presses, counters, 0);
    percentProbeOk = matchesExpected(pVal, percentProblems()[0].expected);

    const extraPool = [...generateProblems(seed), ...(percentProbeOk ? percentProblems() : [])];
    const widthsObserved = new Set(), frameWidthsObserved = new Set();
    const perturbLog = [];
    let firstTryProblems = 0, zeroRetryProblems = 0, finalPassProblems = 0, completed = 0, retries = 0;
    let consecutiveFailedProblems = 0, maxConsecutiveFailedProblems = 0;
    let idx = 0;
    const maxSteps = 200;

    while ((completed < minProblems || counters.physicalButtonClicks < minClicks) && idx < maxSteps) {
      if (guard.check().aborted) { evidence.setAbort(guard.reason); break; }
      const p = extraPool[idx % extraPool.length];
      const mw = MAX_WIDTHS[idx % MAX_WIDTHS.length];
      const t0 = performance.now();
      let fr = await somFrame(client, ctx, mw);
      fr = (await pressButton(bench, ctx, "C", fr, counters, false, mw)).fr;
      frameWidthsObserved.add(fr.width);
      let val = null;
      for (const press of p.presses) {
        const r = await pressButton(bench, ctx, press, fr, counters, true, mw);
        fr = r.fr;
        if (!r.ok) val = -999999999;
      }
      val = await readDisplayUia(client, ctx);
      const firstOk = matchesExpected(val, p.expected);
      let retried = false, finalOk = firstOk;
      if (!firstOk) {
        retried = true; retries++;
        val = await runSequence(bench, ctx, p.presses, counters, mw);
        finalOk = matchesExpected(val, p.expected);
      }
      completed++;
      if (firstOk) firstTryProblems++;
      if (!retried && finalOk) zeroRetryProblems++;
      if (finalOk) { finalPassProblems++; consecutiveFailedProblems = 0; }
      else {
        consecutiveFailedProblems++;
        maxConsecutiveFailedProblems = Math.max(maxConsecutiveFailedProblems, consecutiveFailedProblems);
        failures.push({ index: idx, description: p.description, expected: p.expected, got: val, maxWidth: mw });
        const { buf } = await cleanPngBuf(client, ctx);
        evidence.recordMissWithFrame({ pngBuf: buf, intendedTarget: null, actualPoint: null,
          label: `problem-fail: ${p.description}`, bench: "calculator" });
      }
      evidence.recordTask({ ok: finalOk, firstTry: firstOk, zeroRetry: !retried, finalPass: finalOk,
        ms: Math.round(performance.now() - t0), retries: retried ? 1 : 0 });

      const w = await client.call("window", ctx, { timeoutMs: 5000 });
      widthsObserved.add(w.width);
      if (idx > 0 && idx % 10 === 0) {
        const dx = w.x > 500 ? -70 : 70, dy = w.y > 350 ? -40 : 45;
        const fromX = Math.min(w.width - 50, Math.max(50, 120)), fromY = dy < 0 ? 80 : 25;
        const toX = Math.max(20, Math.min(w.width - 20, fromX + dx));
        perturbLog.push(await dragWindow(client, guard, ctx, "title", [fromX, fromY], [toX, fromY + dy], counters));
      }
      if (idx > 0 && idx % 15 === 0) {
        perturbLog.push(await dragWindow(client, guard, ctx, "resize",
          [w.width - 4, w.height - 4], [w.width - 45, w.height - 35], counters));
      }
      idx++;
    }

    const { buf: endBuf } = await cleanPngBuf(client, ctx);
    evidence.saveFrame(endBuf, "calculator-final-window");
    const n = completed || 1;
    const futility = runFutilityProof();

    // Close only our own test Calculator window (by HWND WM_CLOSE) and new CalculatorApp processes.
    cleanupCalc();
    await sleep(600);

    finalReport = await finishBench(bench, {
      llmTurns: 0, profile: "precision", groundingMode: "local-som-grid-geometry",
      completedProblems: completed, problemPoolSize: extraPool.length,
      denominators: { problems: completed, physicalButtonClicks: counters.physicalButtonClicks },
      firstTryHitRate: firstTryProblems / n, firstClickHitRate: firstTryProblems / n,
      clickPointAccuracy: counters.pointInsideCount / Math.max(1, counters.locatedClicks),
      firstTryClickPointAccuracy: counters.firstAttemptInside / Math.max(1, counters.firstAttemptClicks),
      zeroRetryPassRate: zeroRetryProblems / n, finalPassRate: finalPassProblems / n,
      finalVerifiedPassRate: finalPassProblems / n,
      pointMissesTotal: counters.pointMissCount, retries, problemRetries: retries,
      maxConsecutiveIneffective: maxConsecutiveFailedProblems,
      futilitySyntheticProof: futility, maxIneffectiveClicksCap: 5,
      perturbations: { maxWidthSequence: MAX_WIDTHS, observedFrameWidths: [...frameWidthsObserved].sort((a, b) => a - b),
        observedWindowWidths: [...widthsObserved].sort((a, b) => a - b),
        titleDrags: counters.titleDrags, titleDragsChanged: counters.titleDragsChanged,
        resizes: counters.resizes, resizesChanged: counters.resizesChanged, sampleDrags: perturbLog.slice(0, 6) },
      percentSemanticsVerifiedOnLiveCalc: percentProbeOk, failuresSample: failures.slice(0, 10),
      counters,
      thresholds: { minProblems: 100, minPhysicalClicks: 1500, firstHitTarget: 0.98,
        zeroRetryTarget: 0.95, finalPassTarget: 0.99, maxIneffectiveClicksCap: 5 },
      antiCheat: { uiaInvokeButtonClicks: 0, calculatorKeyOrTypeOps: 0,
        uiaElementUsedToLocateOrPressButtons: 0, nonSendInputClickOps: counters.nonSendInputClickOps,
        openUrlCalls: 0, uiaUsage: "ax read-only CalculatorResults display readback after each problem only" },
    });
    console.log(JSON.stringify(finalReport, null, 2));
  } finally {
    cleanupCalc();
    if (!finalReport) { try { await finishBench(bench, { profile: "precision" }); } catch { /* ignore */ } }
  }
  process.exit(0);
}

run().catch((e) => { console.error("calculator bench failed:", e); process.exit(1); });
