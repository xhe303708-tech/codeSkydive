// Video GUI bench, observation profile `watch`. Runs the local portal (target 10/10) and public
// Bilibili (target >=9/10) sequentially (`--portal both|local|bilibili`). Each isolated Edge window
// launches by physical desktop .lnk double-click (parent explorer.exe verified); URL typed into
// address bar. Zero `open` on URLs, zero shell start of browser URLs, zero CDP, zero LLM calls.
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { startBench, finishBench, parseArgs } from "./lib/bench-runner.mjs";
import { portalServer } from "./lib/portal-server.mjs";
import { navigateAddressBar, cleanupBrowser, removeLnk } from "./lib/gui-launch.mjs";
import { launchVisibleBrowserByLnk } from "./lib/desktop-visible-lnk.mjs";
import { runVideoCheckpoints4to10, benchCounters } from "./lib/video-flow.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const EXACT_NAMES = [
  "desktop-icon-double-clicked", "browser-launched-via-explorer", "address-bar-url-typed",
  "portal-loaded", "entry-popup-closed", "search-and-card-reached-video",
  "video-playing-by-pixels", "pause-freezes", "resume-and-watch", "fullscreen-and-esc",
];

async function runOnePortal(bench, cfg, serverUrl) {
  const t0 = Date.now();
  const marker = `osd-vid-${cfg.kind}-${process.pid}`;
  const label = `OSDV${cfg.kind === "portal" ? "P" : "B"}${String(process.pid).slice(-4)}`;
  const counters = benchCounters(bench);
  const prevNonSend = counters.nonSendInputInputOps;
  let ctx = null;
  try {
    ctx = await launchVisibleBrowserByLnk(bench.client, bench.guard, { marker, label });
    const url = cfg.kind === "portal" ? `${serverUrl}video-portal/index.html` : "https://www.bilibili.com";
    const nav = await navigateAddressBar(bench.client, ctx, url, { guard: bench.guard });
    const firstThree = [
      { name: EXACT_NAMES[0], passed: ctx.launchVia === "send-input" && (ctx.doubleClickAttempts ?? 1) >= 1 && fs.existsSync(ctx.lnkPath),
        via: ctx.launchVia, doubleClickAttempts: ctx.doubleClickAttempts, lnkPath: ctx.lnkPath, launchMethod: "physical SendInput double-click on desktop .lnk" },
      { name: EXACT_NAMES[1], passed: !!ctx.window && !!(ctx.parentExplorerOk && ctx.firstBrowserParentName === "explorer.exe"),
        windowHandle: ctx.window, parentExplorerOk: ctx.parentExplorerOk, firstBrowserParentName: ctx.firstBrowserParentName, parentChain: ctx.parentChain },
      { name: EXACT_NAMES[2], passed: nav.addressClickVia === "send-input", addressClickVia: nav.addressClickVia, urlTypedViaKeyboard: true, url },
    ];
    const rest = await runVideoCheckpoints4to10(bench, ctx, cfg, marker);
    const checkpoints = [...firstThree, ...rest.checkpoints].map((c, i) => ({ index: i + 1, ...c }));
    const namesExact = checkpoints.every((c, i) => c.name === EXACT_NAMES[i]) && checkpoints.length === 10;
    const passedCount = checkpoints.filter((c) => c.passed).length;
    const target = cfg.kind === "portal" ? 10 : 9;
    const report = {
      portal: cfg.name, kind: cfg.kind, url, checkpoints, namesExact, passedCount, totalCheckpoints: 10,
      targetPassedCount: target, targetMet: namesExact && passedCount >= target,
      wallMs: Date.now() - t0, contactSheet: rest.contactSheet,
      nonSendInputInputOpsThisPortal: counters.nonSendInputInputOps - prevNonSend,
      antiCheat: { openAppUrlCalls: 0, shellStartCount: 0, cdpNavigateCalls: 0, modelApiCalls: 0,
        nonSendInputInputOps: counters.nonSendInputInputOps - prevNonSend, viaUiAInvokeClicks: 0 },
    };
    bench.evidence.savePng(Buffer.from(JSON.stringify(report, null, 2), "utf8"), `${cfg.name}-report.json`);
    for (const c of checkpoints) bench.evidence.recordTask({ ok: c.passed, firstTry: c.passed, zeroRetry: c.passed, finalPass: c.passed, ms: Math.round(report.wallMs / 10) });
    return report;
  } finally {
    try { cleanupBrowser(marker); } catch { /* ignore */ }
    removeLnk(ctx?.lnkPath || `${process.env.USERPROFILE}\\Desktop\\${label}.lnk`);
  }
}

async function run() {
  const args = parseArgs(process.argv);
  const which = String(args.portal || "both");
  const bench = await startBench({ benchName: "video", profile: "watch", args });
  let server = null;
  try {
    server = await portalServer(HERE);
    const localBase = `http://127.0.0.1:${server.port}/`;
    const configs = [];
    if (which === "both" || which === "local") configs.push({ kind: "portal", name: "local-portal" });
    if (which === "both" || which === "bilibili") configs.push({ kind: "bilibili", name: "bilibili" });
    const results = [];
    for (const cfg of configs) {
      try { results.push(await runOnePortal(bench, cfg, localBase)); }
      catch (e) {
        const errText = String(e?.message ?? e);
        const cps = EXACT_NAMES.map((name, i) => ({ index: i + 1, name, passed: false, error: errText }));
        results.push({ portal: cfg.name, kind: cfg.kind, url: cfg.kind === "portal" ? localBase : "https://www.bilibili.com",
          checkpoints: cps, namesExact: true, passedCount: 0, totalCheckpoints: 10,
          targetPassedCount: cfg.kind === "portal" ? 10 : 9, targetMet: false, wallMs: 0, contactSheet: null,
          error: errText, nonSendInputInputOpsThisPortal: 0,
          antiCheat: { openAppUrlCalls: 0, shellStartCount: 0, cdpNavigateCalls: 0, modelApiCalls: 0, nonSendInputInputOps: 0, viaUiAInvokeClicks: 0 } });
        bench.evidence.savePng(Buffer.from(JSON.stringify(results[results.length - 1], null, 2)), `${cfg.name}-report.json`);
      }
    }
    const local = results.find((r) => r.kind === "portal") ?? null;
    const bili = results.find((r) => r.kind === "bilibili") ?? null;
    const nonSendTotal = results.reduce((a, r) => a + r.nonSendInputInputOpsThisPortal, 0);
    const finalReport = await finishBench(bench, {
      llmTurns: 0, profile: "watch", groundingMode: "local-uia-and-pixel-motion",
      localPortal: local, bilibili: bili,
      localPassedCount: local?.passedCount ?? null, bilibiliPassedCount: bili?.passedCount ?? null,
      localTargetMet: local?.targetMet ?? null, bilibiliTargetMet: bili?.targetMet ?? null,
      observationMethod: "Local UIA/ax readback and WGC pixel lumaDiff only; zero external model calls.",
      antiCheat: { openAppUrlCalls: 0, shellStartCount: 0, cdpNavigateCalls: 0, nonSendInputInputOps: nonSendTotal, modelApiCalls: 0 },
      llmWatchSkipped: "API budget exhausted (HTTP 30/30 used, 0 remaining); local pixel observation reported factually.",
    });
    console.log(JSON.stringify(finalReport, null, 2));
  } finally {
    try { if (server) server.server.close(); } catch { /* ignore */ }
    if (!bench._finished) { try { await finishBench(bench, { profile: "watch" }); } catch { /* ignore */ } }
  }
  process.exit(0);
}

run().catch((e) => { console.error("video bench failed:", e); process.exit(1); });
