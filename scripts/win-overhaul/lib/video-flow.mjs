// Video checkpoints 4..10 for local portal and Bilibili. All activation via physical SendInput
// mouse clicks (`via:"send-input"`) and physical keys (Esc); UIA/ax/hit_test used read-only for
// locating and label readback. Pixel motion measured locally via clean-frame lumaDiff (zero LLM).
import { captureFrames, motionScores } from "./watch.mjs";
import { tile2x2, changedFraction, decodePng } from "./png-tile.mjs";
import { sleep } from "./observe.mjs";
import {   cleanFrame, readAxText, windowTitleOf, uiaFind, hitAt, clickScreenPoint, clickUiaWant, typeSearchText, pressPhysicalKey, screenRectToCrop, syncBrowserContext, mean } from "./video-locate.mjs";
const cp = (name, passed, detail = {}) => ({ name, passed: !!passed, ...detail });
export function benchCounters(bench) {
  bench._videoCounters ??= { mouseClicks: 0, sendInputClicks: 0, nonSendInputInputOps: 0 };
  return bench._videoCounters;
}
const pngB64 = (fr) => Buffer.from(fr.png, "base64");
const winPng = (fr) => decodePng(pngB64(fr));
function progressFromAx(ax) {
  const m = String(ax ?? "").match(/(\d{1,3}):(\d{2})\s*\/\s*(\d{1,3}):(\d{2})/); return m ? { curSec: Number(m[1]) * 60 + Number(m[2]), totalSec: Number(m[3]) * 60 + Number(m[4]), text: m[0] } : null;
}
async function playerInteriorCrop(bench, ctx, cfg) {
  const fr = await cleanFrame(bench.client, ctx);
  let rect = null, method = "fallback-interior";
  if (cfg.kind === "portal") {
    const el = (await uiaFind(bench.client, ctx, { id: "video" })) ?? (await uiaFind(bench.client, ctx, { text: "player-video" }));
    if (el?.x != null) { rect = [el.x - 200, el.y - 110, 400, 220]; method = "uia-video-element-centre-interior"; }
  } else {
    const pb = await findPlayPause(bench, ctx, cfg);
    if (pb?.sx != null && pb.sy > 320) {
      const ht = await hitAt(bench.client, ctx, Math.round(pb.sx + 150), Math.round(pb.sy - 170)), b = ht?.bbox;
      if (b && b[2] > 250 && b[2] < 0.95 * fr.window.width && b[1] < pb.sy - 100) { rect = [b[0] + 0.22 * b[2], b[1] + 0.32 * b[3], 0.22 * b[2], 0.18 * b[3]]; method = `player-bbox-above-play-btn(${b[0]},${b[1]},${b[2]}x${b[3]})`; }
      else { rect = [pb.sx - 10, pb.sy - 390, 300, 200]; method = "above-play-button-interior"; }
    }
  }
  if (!rect) rect = [fr.window.x + 0.09 * fr.window.width, fr.window.y + 0.28 * fr.window.height, 0.16 * fr.window.width, 0.16 * fr.window.height];
  return { crop: screenRectToCrop(fr, rect), rect: rect.map((v) => Math.round(v)), method, hit: null };
}
function bgCropRect(fr) { return [Math.round(fr.window.x + 0.02 * fr.window.width), Math.round(fr.window.y + 0.01 * fr.window.height), 60, 12]; }
async function elAtIndex(client, ctx, ax, pred) {
  const line = String(ax).split(/\r?\n/).find((l) => (typeof pred === "function" ? pred(l) : pred.test(l)));
  const m = line?.trim().match(/^(\d+)/); if (!m) return null;
  try { return await client.call("element", { ...ctx, index: Number(m[1]) }, { timeoutMs: 4000 }); } catch { return null; }
}
async function findAxControl(bench, ctx, pred, anchor) {
  const ax = await readAxText(bench.client, ctx);
  const lines = ax.split(/\r?\n/).filter((l) => /\bbutton\b/.test(l) && (typeof pred === "function" ? pred(l) : pred.test(l))).slice(0, 30);
  let best = null, bestD = Infinity;
  for (const l of lines) {
    const idx = Number(l.trim().match(/^(\d+)/)?.[1]); if (!Number.isInteger(idx)) continue;
    try { const el = await bench.client.call("element", { ...ctx, index: idx }, { timeoutMs: 3000 }); const d = el?.x != null ? Math.hypot(el.x - anchor[0], el.y - anchor[1]) : Infinity; if (d < bestD) { bestD = d; best = el; } } catch { /* next */ }
  }
  return best;
}
async function findPlayPause(bench, ctx, cfg) {
  if (cfg.kind === "portal") {
    const el = await uiaFind(bench.client, ctx, { id: "play-pause" });
    if (el?.x != null) return { sx: el.x, sy: el.y, label: el.label ?? "", method: "uia-id-play-pause" };
  } else {
    const fr = await cleanFrame(bench.client, ctx);
    const anchor = [fr.window.x + 0.04 * fr.window.width, fr.window.y + 0.68 * fr.window.height];
    const exact = await findAxControl(bench, ctx, (l) => /button\s+播放\/暂停/.test(l), anchor);
    const el = exact ?? await findAxControl(bench, ctx, /button.*(暂停|播放)/, anchor);
    if (el?.x != null) return { sx: el.x, sy: el.y, label: el.label ?? "", method: exact ? "ax-button-play-pause-exact" : "ax-button-play-pause-near" };
  }
  const fr = await cleanFrame(bench.client, ctx);
  return { sx: Math.round(fr.window.x + 0.03 * fr.window.width), sy: Math.round(fr.window.y + 0.675 * fr.window.height), label: null, method: "player-bottom-left-fallback" };
}
async function findFullscreenBtn(bench, ctx, cfg) {
  if (cfg.kind === "portal") {
    const el = await uiaFind(bench.client, ctx, { id: "fullscreen" });
    if (el?.x != null) return { sx: el.x, sy: el.y, method: "uia-id-fullscreen" };
  } else {
    const fr = await cleanFrame(bench.client, ctx);
    const anchor = [fr.window.x + 0.60 * fr.window.width, fr.window.y + 0.68 * fr.window.height];
    const el = await findAxControl(bench, ctx, (l) => /button\s+(?:退出全屏|全屏)/.test(l), anchor);
    if (el?.x != null) return { sx: el.x, sy: el.y, label: el.label ?? "", method: "ax-button-fullscreen" };
  }
  const fr = await cleanFrame(bench.client, ctx);
  return { sx: Math.round(fr.window.x + 0.60 * fr.window.width), sy: Math.round(fr.window.y + 0.675 * fr.window.height), method: "bottom-right-fallback" };
}
async function step4PortalLoaded(bench, ctx, cfg) {
  let ok = false, ax = "", title = "";
  for (let i = 0; i < 20 && !ok; i++) {
    ax = await readAxText(bench.client, ctx); title = windowTitleOf(ax);
    ok = cfg.kind === "portal" ? (/codeSkydive|视频门户/.test(title) && ax.includes("search-input")) : /bilibili|哔哩哔哩/i.test(title);
    if (!ok) await sleep(500);
  }
  bench.evidence.savePng(pngB64(await cleanFrame(bench.client, ctx)), `${cfg.name}-04-portal-loaded.png`);
  return cp("portal-loaded", ok, { windowTitle: title, axHasSearchInput: ax.includes("search-input") });
}
async function step5EntryPopupClosed(bench, ctx, cfg) {
  const c = benchCounters(bench);
  if (cfg.kind === "bilibili") {
    const ax = await readAxText(bench.client, ctx);
    return cp("entry-popup-closed", true, { popupState: "absent", note: "Spec allows absent; Bilibili has no blocking entry modal (hover login card non-modal).", loginTextSeen: ax.includes("登录") });
  }
  const before = await uiaFind(bench.client, ctx, { id: "modal-close" });
  if (!before) return cp("entry-popup-closed", true, { popupState: "already-absent" });
  const click = await clickUiaWant(bench, ctx, { id: "modal-close" }, "modal-close", c);
  let closed = false;
  for (let i = 0; i < 10 && !closed; i++) {
    await sleep(300);
    closed = !(await uiaFind(bench.client, ctx, { id: "modal-close" })) && !(await readAxText(bench.client, ctx)).includes("ID: modal-close");
  }
  return cp("entry-popup-closed", closed && click.via === "send-input", { action: "physical-mouse-click-close", via: click.via, goneVerified: closed, beforeLabel: before.label });
}
async function step6Portal(bench, ctx, cfg) {
  const c = benchCounters(bench);
  const inClick = await clickUiaWant(bench, ctx, { id: "search-input" }, "search-input", c);
  const typeVia = await typeSearchText(bench, ctx, "自然", c);
  const btnClick = await clickUiaWant(bench, ctx, { id: "search-btn" }, "search-btn", c);
  await sleep(800);
  const ax1 = await readAxText(bench.client, ctx);
  const filtered = (ax1.match(/card-clip-/g) ?? []).length === 1 && ax1.includes("card-clip-1");
  const cardEl = await uiaFind(bench.client, ctx, { text: "card-clip-1" });
  let cardClick = { via: null };
  if (cardEl?.x != null) cardClick = await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), cardEl.x, cardEl.y, "card-clip-1", c);
  await sleep(1400); syncBrowserContext(ctx, cfg.marker);
  const ax = await readAxText(bench.client, ctx);
  const titleEl = await uiaFind(bench.client, ctx, { id: "player-title" });
  const playerVisible = ax.includes("ID: player-title") || !!(await uiaFind(bench.client, ctx, { id: "video" }));
  bench.evidence.savePng(pngB64(await cleanFrame(bench.client, ctx)), `${cfg.name}-06-player-open.png`);
  const ok = inClick.via === "send-input" && btnClick.via === "send-input" && typeVia === "send-input"
    && filtered && cardClick.via === "send-input" && playerVisible && ax.includes("流光圆环");
  return cp("search-and-card-reached-video", ok, { searchTerm: "自然", inputClickVia: inClick.via, typeVia, searchButtonVia: btnClick.via,
    filteredExactlyOneResult: filtered, cardClickVia: cardClick.via, cardElementLabel: cardEl?.label ?? null,
    playerVisible, playerTitle: titleEl?.label ?? null, windowTitle: windowTitleOf(ax) });
}
async function step6Bilibili(bench, ctx, cfg, marker) {
  const c = benchCounters(bench);
  await sleep(1200); syncBrowserContext(ctx, marker);
  const nonSearchEdit = (l) => /\bedit\b/.test(l) && !l.includes("地址和搜索");
  const ax0 = await readAxText(bench.client, ctx);
  // Prefer the hero search input near the proven (1007, 112) screen position over top sticky mini box.
  let elIn = await elAtIndex(bench.client, ctx, ax0, (l) => nonSearchEdit(l) && !l.includes("搜索框")) ?? await elAtIndex(bench.client, ctx, ax0, nonSearchEdit);
  if (elIn && (elIn.y < 88 || elIn.x > 1400)) {
    const lines = ax0.split(/\r?\n/).filter(nonSearchEdit);
    for (const l of lines) {
      const idx = Number(l.trim().match(/^(\d+)/)?.[1]); if (!Number.isInteger(idx)) continue;
      try { const e = await bench.client.call("element", { ...ctx, index: idx }, { timeoutMs: 3000 }); if (e?.x > 650 && e.x < 1250 && e.y > 90 && e.y < 160) { elIn = e; break; } } catch { /* next */ }
    }
  }
  let inClick = { via: null }, typeVia = null, verifiedTyped = false;
  if (elIn) {
    inClick = await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), elIn.x, elIn.y, "bilibili-search-box", c);
    typeVia = await typeSearchText(bench, ctx, "猫咪", c);
    verifiedTyped = (await readAxText(bench.client, ctx)).split(/\r?\n/).filter(nonSearchEdit).some((l) => l.includes("猫咪"));
  }
  const magX = elIn ? elIn.x + 256 : null, magY = elIn ? elIn.y : null;
  const btnClick = elIn ? await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), magX, magY, "bilibili-search-magnifier", c) : { via: null };
  const onResults = (t) => windowTitleOf(t).includes("猫咪") || /Value:\s*https?:\/\/search\.bilibili\.com\//i.test(t);
  const videoLinksOf = (t) => t.split(/\r?\n/).map((l) => l.trim().match(/^(\d+)\s+hyperlink\s+.*\/video\//i)).filter(Boolean);
  await sleep(3500); syncBrowserContext(ctx, marker);
  let ax = await readAxText(bench.client, ctx), enterFallbackUsed = false;
  if (!onResults(ax) || videoLinksOf(ax).length === 0) {
    const tabEl = await elAtIndex(bench.client, ctx, ax, (l) => /tab item .*猫咪/i.test(l));
    if (tabEl?.x != null) { await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), tabEl.x, tabEl.y, "tab-results", c); await sleep(1200); ax = await readAxText(bench.client, ctx); }
  }
  if (!onResults(ax)) {
    enterFallbackUsed = true; await pressPhysicalKey(bench, ctx, "enter", c); await sleep(3500); syncBrowserContext(ctx, marker);
    ax = await readAxText(bench.client, ctx);
  }
  let videoLinks = videoLinksOf(ax), resultsWaitMs = 0;
  for (let i = 0; i < 12 && videoLinks.length === 0; i++) { await sleep(800); resultsWaitMs += 800; ax = await readAxText(bench.client, ctx); videoLinks = videoLinksOf(ax); }
  const reachedResults = onResults(ax) && videoLinks.length > 0;
  bench.evidence.savePng(pngB64(await cleanFrame(bench.client, ctx)), `${cfg.name}-06b-results.png`);
  let cardClick = { via: null, clicked: false }, chosenTitle = null, cardY = null;
  for (const m of videoLinks.slice(0, 12)) {
    try {
      const el = await bench.client.call("element", { ...ctx, index: Number(m[1]) }, { timeoutMs: 4000 });
      if (el?.x != null && el.y > 200 && el.y < 950 && el.x > 20 && el.x < 1890) { chosenTitle = el.label ?? null; cardY = Math.round(el.y); cardClick = { ...(await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), el.x, el.y, "bilibili-video-result-card", c)), clicked: true }; break; }
    } catch { /* next */ }
  }
  await sleep(4500); syncBrowserContext(ctx, marker);
  let vax = await readAxText(bench.client, ctx);
  const onVideoUrl = (t) => /Value:\s*https?:\/\/www\.bilibili\.com\/video\//i.test(t);
  if (!onVideoUrl(vax)) {
    const tabs = vax.split(/\r?\n/).filter((l) => /\btab item\b/.test(l) && !/猫咪-|哔哩哔哩 \(゜/.test(l)).reverse();
    for (const t of tabs) {
      const m = t.trim().match(/^(\d+)/); if (!m) continue;
      try {
        const te = await bench.client.call("element", { ...ctx, index: Number(m[1]) }, { timeoutMs: 3000 });
        if (te?.x != null && te.y < 50) { await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), te.x, te.y, "video-tab", c); await sleep(2200); vax = await readAxText(bench.client, ctx); if (onVideoUrl(vax)) break; }
      } catch { /* next */ }
    }
  }
  bench.evidence.savePng(pngB64(await cleanFrame(bench.client, ctx)), `${cfg.name}-06c-after-card-click.png`);
  const vTitle = windowTitleOf(vax), reachedVideo = !!(cardClick.clicked && cardClick.via === "send-input" && onVideoUrl(vax));
  return cp("search-and-card-reached-video", inClick.via === "send-input" && verifiedTyped && reachedResults && reachedVideo, {
    searchTerm: "猫咪", inputTargetScreen: elIn ? [elIn.x, elIn.y] : null, inputClickVia: inClick.via, typedValueVerified: verifiedTyped, typeVia,
    magnifierTarget: magX != null ? [magX, magY] : null, magnifierClickVia: btnClick.via, enterFallbackUsed, reachedResults, resultsWaitMs,
    videoLinkCount: videoLinks.length, chosenTitle, cardScreenY: cardY, cardClickVia: cardClick.via, finalWindowTitle: vTitle, reachedVideoPage: reachedVideo });
}
async function steps7to10(bench, ctx, cfg) {
  const c = benchCounters(bench), steps = [];
  const pinfo = await playerInteriorCrop(bench, ctx, cfg);
  let playFrames = await captureFrames(bench.client, ctx, 7, 560, pinfo.crop);
  let playScores = motionScores(playFrames), meanMotion = mean(playScores);
  const meanBeforePlayClick = meanMotion;
  let clickedPlayToStart = false;
  if (meanMotion < 1.5 || playScores.filter((s) => s > 1.5).length < 3) {
    clickedPlayToStart = true;
    const t = await findPlayPause(bench, ctx, cfg);
    await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), t.sx, t.sy, "start-playback", c);
    await sleep(700);
    playFrames = await captureFrames(bench.client, ctx, 7, 560, pinfo.crop);
    playScores = motionScores(playFrames); meanMotion = mean(playScores);
  }
  const movingPairs = playScores.filter((s) => s > 1.5).length;
  const frBg = await cleanFrame(bench.client, ctx);
  const bgFrames = await captureFrames(bench.client, ctx, 4, 650, screenRectToCrop(frBg, bgCropRect(frBg)));
  const bgMean = mean(motionScores(bgFrames));
  bench.evidence.savePng(playFrames[playFrames.length - 1].pngBuf, `${cfg.name}-07-playing-crop.png`);
  steps.push(cp("video-playing-by-pixels", meanMotion >= 1.5 && movingPairs >= 3, {
    playerCropRectScreen: pinfo.rect, locateMethod: pinfo.method, sampleSpanMs: 3360, meanMotionLuma: Number(meanMotion.toFixed(3)),
    scores: playScores, movingPairsCount: movingPairs, staticBackgroundMeanMotion: Number(bgMean.toFixed(3)), clickedPlayToStart, meanMotionBeforePlayClick: Number(meanBeforePlayClick.toFixed(3)),
  }));
  let pt = await findPlayPause(bench, ctx, cfg);
  if (cfg.kind === "portal" && pt.label === "播放") {
    await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), pt.sx, pt.sy, "ensure-playing-before-pause", c);
    await sleep(600); pt = await findPlayPause(bench, ctx, cfg);
  }
  const pauseClick = await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), pt.sx, pt.sy, "pause-button", c);
  await sleep(950);
  const ptAfter = await findPlayPause(bench, ctx, cfg);
  const pauseScores = motionScores(await captureFrames(bench.client, ctx, 4, 700, pinfo.crop));
  const allFrozen = pauseScores.every((s) => s < 1.5);
  const labelChanged = !!(pt.label && ptAfter.label && pt.label !== ptAfter.label);
  steps.push(cp("pause-freezes", allFrozen && pauseClick.via === "send-input" && (cfg.kind !== "portal" || labelChanged), {
    pauseClickVia: pauseClick.via, scores: pauseScores, maxMotion: Math.max(...pauseScores), allBelow1_5: allFrozen,
    labelBefore: pt.label, labelAfter: ptAfter.label, buttonLabelChanged: labelChanged, locateMethod: pt.method, targetScreen: [Math.round(pt.sx), Math.round(pt.sy)],
  }));
  const rt = await findPlayPause(bench, ctx, cfg);
  const rClick = await clickScreenPoint(bench, ctx, await cleanFrame(bench.client, ctx), rt.sx, rt.sy, "resume-button", c);
  const progBefore = progressFromAx(await readAxText(bench.client, ctx));
  await sleep(300);
  const wFrames = await captureFrames(bench.client, ctx, 5, 3800, pinfo.crop);
  const wScores = motionScores(wFrames), wMean = mean(wScores), wMoving = wScores.filter((s) => s > 1.5).length;
  const afterAx = await readAxText(bench.client, ctx), progAfter = progressFromAx(afterAx);
  const titleEl = cfg.kind === "portal" ? await uiaFind(bench.client, ctx, { id: "player-title" }) : null;
  const title = titleEl?.label || windowTitleOf(afterAx);
  let deltaSec = null;
  if (progBefore && progAfter && progBefore.totalSec > 0) deltaSec = (progAfter.curSec - progBefore.curSec + progBefore.totalSec) % progBefore.totalSec;
  const afterLabel = cfg.kind === "portal" ? (await uiaFind(bench.client, ctx, { id: "play-pause" }))?.label ?? null : null;
  const sheetPath = bench.evidence.savePng(tile2x2(wFrames.slice(0, 4).map((f) => f.pngBuf)), `${cfg.name}-player-contact-sheet.png`);
  bench.evidence.setContactSheet(sheetPath); bench._contactSheetPath = sheetPath;
  bench.evidence.savePng(pngB64(await cleanFrame(bench.client, ctx)), `${cfg.name}-09-after-watch-window.png`);
  const observationText = `Title="${title}" | after resume button label="${afterLabel ?? "n/a"}" | progress ${progBefore?.text ?? "n/a"} -> ${progAfter?.text ?? "n/a"} | player pixel motion mean=${wMean.toFixed(2)} over 15.2s (${wMoving}/4 intervals > 1.5 luma) | local WGC pixel observation only (no external model)`;
  steps.push(cp("resume-and-watch", rClick.via === "send-input" && wMean >= 1.5 && wMoving >= 3, {
    resumeClickVia: rClick.via, scores: wScores, meanMotionLuma: Number(wMean.toFixed(3)), movingIntervals: wMoving,
    progressBefore: progBefore?.text ?? null, progressAfter: progAfter?.text ?? null, deltaSecWithinLoop: deltaSec,
    title, contactSheet: sheetPath, observationText, methodNote: "Local pixel lumaDiff on clean full-frame interior crop; zero external vision model calls.",
  }));
  const beforeFr = await cleanFrame(bench.client, ctx);
  const ft = await findFullscreenBtn(bench, ctx, cfg);
  const fsClick = await clickScreenPoint(bench, ctx, beforeFr, ft.sx, ft.sy, "fullscreen-button", c);
  await sleep(1600);
  const inFsFr = await cleanFrame(bench.client, ctx);
  bench.evidence.savePng(pngB64(inFsFr), `${cfg.name}-10-fullscreen.png`);
  const decB = winPng(beforeFr), decF = winPng(inFsFr);
  const topRect = [0, 0, decB.width, Math.min(80, decB.height)];
  const topChOnFs = changedFraction(decB, decF, topRect);
  const fsBtnInFs = await findFullscreenBtn(bench, ctx, cfg);
  const enteredFs = topChOnFs > 0.15 || Math.abs(fsBtnInFs.sy - ft.sy) > 50;
  const escVia = await pressPhysicalKey(bench, ctx, "esc", c);
  await sleep(1200);
  const afterEscFr = await cleanFrame(bench.client, ctx);
  bench.evidence.savePng(pngB64(afterEscFr), `${cfg.name}-10-after-esc.png`);
  const decA = winPng(afterEscFr);
  const topChAfterEsc = changedFraction(decB, decA, topRect);
  const fsBtnAfter = await findFullscreenBtn(bench, ctx, cfg);
  const posRestored = Math.abs(fsBtnAfter.sy - ft.sy) <= 45;
  const restoredAfterEsc = escVia === "send-input" && topChAfterEsc < 0.15 && posRestored;
  steps.push(cp("fullscreen-and-esc", fsClick.via === "send-input" && enteredFs && restoredAfterEsc, {
    fsClickVia: fsClick.via, fsLocateMethod: ft.method, buttonYScreenBefore: ft.sy, buttonYScreenInFs: fsBtnInFs.sy, buttonYScreenAfterEsc: fsBtnAfter.sy,
    topStripFractionChangedOnEnterFs: Number(topChOnFs.toFixed(3)), topStripFractionDiffAfterEscVsBefore: Number(topChAfterEsc.toFixed(3)),
    enteredFullscreenMeasured: enteredFs, escVia, restoredAfterEscMeasured: restoredAfterEsc,
  }));
  return steps;
}
export async function runVideoCheckpoints4to10(bench, ctx, cfg, marker) {
  ctx.marker = marker; syncBrowserContext(ctx, marker);
  const c4 = await step4PortalLoaded(bench, ctx, cfg);
  const c5 = await step5EntryPopupClosed(bench, ctx, cfg);
  syncBrowserContext(ctx, marker);
  const c6 = cfg.kind === "portal" ? await step6Portal(bench, ctx, cfg) : await step6Bilibili(bench, ctx, cfg, marker);
  if (!c6.passed) {
    const skip = (name) => cp(name, false, { skipped: "step 6 (search-and-card-reached-video) failed to reach player" });
    return { checkpoints: [c4, c5, c6, skip("video-playing-by-pixels"), skip("pause-freezes"), skip("resume-and-watch"), skip("fullscreen-and-esc")], contactSheet: null, counters: benchCounters(bench) };
  }
  await sleep(1200);
  const rest = await steps7to10(bench, ctx, cfg);
  return { checkpoints: [c4, c5, c6, ...rest], contactSheet: bench._contactSheetPath ?? null, counters: benchCounters(bench) };
}
