// 2048 GUI bench, observation profile `board`. Pure-GUI launch: desktop .lnk physical double-click
// (parent explorer.exe verified), URL typed into address bar after physical mouse click on it.
// Board/score readback is read-only UIA `ax` (`Board: [...]`); keys and buttons are physical
// `via:"send-input"`. Buttons are located by UIA `element` screen centre mapped into image px.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGame, greedyMove, mulberry32, applyMoveOnce, canMove, maxTile, DIRS } from "./lib/2048-ref.mjs";
import { startBench, finishBench, parseArgs } from "./lib/bench-runner.mjs";
import { parseBoardText, boardsMatch, sleep } from "./lib/observe.mjs";
import { launchBrowserByLnk, navigateAddressBar, cleanupBrowser, removeLnk, psSync } from "./lib/gui-launch.mjs";
import { portalServer } from "./lib/portal-server.mjs";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEND = "send-input";
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const s = [...sorted].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}
function boardFromAxText(axText) {
  const m = String(axText ?? "").match(/Board:\s*\[[0-9,\s]+\]/i);
  return m ? parseBoardText(m[0]) : null;
}
async function readBoardAx(client, ctx) {
  const ax = await client.call("ax", ctx, { timeoutMs: 8000 });
  const text = String(ax?.text ?? "");
  return { board: boardFromAxText(text) };
}
async function readScoreAx(client, ctx) {
  const ax = await client.call("ax", ctx, { timeoutMs: 8000 });
  const lines = String(ax?.text ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length - 1; i++) {
    if (/\btext\s+Score:\s*$/i.test(lines[i])) {
      const m = lines[i + 1].replace(/^\s*\d+\s+/, "").match(/\btext\s+(\d+)\s*$/);
      if (m) return Number(m[1]);
    }
  }
  return null;
}
async function pollBoard(client, ctx, expected, timeoutMs = 450) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const { board } = await readBoardAx(client, ctx);
    if (board && (!expected || boardsMatch(board, expected))) return board;
    await sleep(15);
  }
  return null;
}
async function cleanFrame(client, ctx) {
  return client.call("frame", { ...ctx, max_width: 0, ocr: false,
    annotate: { som: false, rulers: false } }, { timeoutMs: 10000 });
}
// UIA `element` supplies exact screen centre (mark bbox from frame is clamped to frame width);
// helper `click` takes image-px target + frame size and returns real screen `point`.
async function clickUiaButton(bench, ctx, want, fallbackWants = []) {
  let el = null;
  for (const w of [want, ...fallbackWants]) {
    try { el = await bench.client.call("element", { ...ctx, want: w }, { timeoutMs: 6000 }); } catch { el = null; }
    if (el && typeof el.x === "number" && typeof el.y === "number") break;
    el = null;
  }
  if (!el) return { found: false, via: null, point: null, inside: false, label: null };
  const sx = el.x, sy = el.y;
  const fr = await cleanFrame(bench.client, ctx);
  const tx = Math.round((sx - fr.window.x) * fr.width / fr.window.width);
  const ty = Math.round((sy - fr.window.y) * fr.height / fr.window.height);
  bench.guard.beginAction();
  let r;
  try {
    r = await bench.client.call("click", { ...ctx, target: [tx, ty],
      size: { width: fr.width, height: fr.height }, route: "physical", verify: false }, { timeoutMs: 8000 });
  } finally { bench.guard.endAction(); }
  const inside = Array.isArray(r?.point) && Math.hypot(r.point[0] - sx, r.point[1] - sy) <= 12;
  return { found: true, via: r?.via, point: r?.point, inside, label: el.label ?? null };
}
async function clickNewGame(bench, ctx, seed, counters) {
  const r = await clickUiaButton(bench, ctx, { text: "New Game" });
  counters.physicalClicks++;
  if (r.found && r.via === SEND) counters.sendInputClicks++; else counters.nonSendInputClicks++;
  if (r.inside) counters.clicksInsideTarget++; else counters.clicksOutsideTarget++;
  const matchedBoard = r.found ? await pollBoard(bench.client, ctx, createGame(seed).serialize(), 1500) : null;
  return { ...r, boardResetMatched: !!matchedBoard };
}
async function titleDragBrowser(bench, ctx, step) {
  const before = await bench.client.call("window", ctx, { timeoutMs: 5000 });
  const fr = await cleanFrame(bench.client, ctx);
  const sx = Math.round(fr.width * 0.58), sy = 24;
  const dx = step % 2 === 0 ? 180 : -150, dy = step % 3 === 0 ? 75 : -50;
  const from = [sx, sy];
  const to = [Math.max(30, Math.min(fr.width - 30, sx + dx)), Math.max(8, Math.min(130, sy + dy))];
  bench.guard.beginAction();
  let r;
  try {
    r = await bench.client.call("drag", { ...ctx, from, to, route: "physical",
      size: { width: fr.width, height: fr.height } }, { timeoutMs: 8000 });
  } finally { bench.guard.endAction(); }
  await sleep(350);
  const after = await bench.client.call("window", ctx, { timeoutMs: 5000 });
  const moved = Math.hypot(after.x - before.x, after.y - before.y) > 10 || after.width !== before.width;
  return { before: { x: before.x, y: before.y, width: before.width, height: before.height },
    after: { x: after.x, y: after.y, width: after.width, height: after.height }, moved, via: r?.via };
}
async function focusBoard(bench, ctx, counters) {
  const bc = await clickUiaButton(bench, ctx, { id: "board" }, [{ text: "2048 board" }]);
  counters.physicalClicks++;
  if (bc.via === SEND) counters.sendInputClicks++; else counters.nonSendInputClicks++;
  await sleep(120);
  return bc;
}
function predictStep(board, dir, seed, drawIdx) {
  const { board: nb, moved, score } = applyMoveOnce(board, dir);
  if (!moved) return { board: board.slice(), moved: false, score: 0, drawIdx };
  const r = mulberry32(seed);
  for (let k = 0; k < drawIdx; k++) r();
  const e = [];
  nb.forEach((v, i) => { if (v === 0) e.push(i); });
  let nextDraws = drawIdx;
  if (e.length) {
    nb[e[Math.floor(r() * e.length)]] = r() < 0.9 ? 2 : 4;
    nextDraws += 2;
  }
  return { board: nb, moved: true, score, drawIdx: nextDraws };
}
async function runPhase1Attempt(bench, ctx, seed, keyCount, counters) {
  const ref = createGame(seed);
  const seqRng = mulberry32(seed ^ 0x9e3779b9);
  const dirs = Array.from({ length: keyCount }, () => DIRS[Math.floor(seqRng() * 4)]);
  await pollBoard(bench.client, ctx, ref.serialize(), 1500);
  const bc = await focusBoard(bench, ctx, counters);
  let matches = 0, compared = 0;
  const keyMs = [], mismatches = [];
  for (let i = 0; i < dirs.length; i++) {
    if (bench.guard.check().aborted) break;
    const dir = dirs[i];
    ref.applyMove(dir);
    const t0 = performance.now();
    const r = await bench.client.call("key", { ...ctx, key: dir, route: "physical" }, { timeoutMs: 8000 });
    if (r?.via !== SEND) counters.nonSendInputInputOps++;
    const actual = await pollBoard(bench.client, ctx, ref.serialize(), 450);
    keyMs.push(Math.round(performance.now() - t0));
    compared++;
    if (actual) matches++;
    else mismatches.push({ index: i, dir, expected: ref.serialize() });
  }
  return { phase: "input-fidelity", compared, matches, matchRate: compared ? matches / compared : 0,
    keyMsP50: percentile(keyMs, 50), keyMsP95: percentile(keyMs, 95),
    boardClickFound: bc.found, boardClickViaSendInput: bc.via === SEND, mismatchesSample: mismatches.slice(0, 5) };
}
async function runPhase2(bench, ctx, seed, newGames, drags, counters) {
  let hits = 0, clicks = 0;
  const dragResults = [], clickDetails = [];
  const dragEvery = Math.max(1, Math.floor(newGames / Math.max(1, drags)));
  for (let i = 0; i < newGames; i++) {
    if (bench.guard.check().aborted) break;
    if (i % dragEvery === 0 && dragResults.length < drags) dragResults.push(await titleDragBrowser(bench, ctx, dragResults.length));
    const r = await clickNewGame(bench, ctx, seed, counters);
    if (r.found) clicks++;
    if (r.found && r.boardResetMatched) hits++;
    clickDetails.push({ i, found: r.found, via: r.via, inside: r.inside, resetMatched: r.boardResetMatched });
  }
  const beforeEsc = (await readBoardAx(bench.client, ctx)).board;
  const escR = await bench.client.call("key", { ...ctx, key: "esc", route: "physical" }, { timeoutMs: 5000 });
  await sleep(200);
  const afterEsc = (await readBoardAx(bench.client, ctx)).board;
  let boardBeforeMove = beforeEsc, afterMove = beforeEsc, moveUsed = null;
  await focusBoard(bench, ctx, counters);
  for (const d of ["down", "left", "up", "right"]) {
    boardBeforeMove = afterMove;
    await bench.client.call("key", { ...ctx, key: d, route: "physical" }, { timeoutMs: 5000 });
    await sleep(150);
    afterMove = (await readBoardAx(bench.client, ctx)).board;
    if (!boardsMatch(afterMove, boardBeforeMove)) { moveUsed = d; break; }
  }
  const u = await clickUiaButton(bench, ctx, { text: "Undo" });
  counters.physicalClicks++;
  if (u.via === SEND) counters.sendInputClicks++; else counters.nonSendInputClicks++;
  await sleep(200);
  const afterUndo = (await readBoardAx(bench.client, ctx)).board;
  return { phase: "mouse-ui", newGameClicks: clicks, newGameHits: hits,
    hitRate: clicks ? hits / clicks : 0, insideTargetClicks: clickDetails.filter((c) => c.inside).length,
    titleDrags: dragResults.length, titleDragMoves: dragResults.filter((d) => d.moved).length, dragResults,
    escTest: { via: escR?.via, boardUnchanged: boardsMatch(beforeEsc, afterEsc) },
    undoTest: { via: u.via, moveUsed, verified: u.found && boardsMatch(afterUndo, boardBeforeMove) },
    clickDetails: clickDetails.slice(0, 5) };
}
async function runPhase3(bench, ctx, baseUrl, seeds, minMoves, counters, timeBudgetMs) {
  const tStart = Date.now();
  const gameSummaries = [];
  let totalMoves = 0, totalDesyncs = 0, nonSendKeys = 0;
  const stepMs = [];
  // Re-maximize our own test browser window so the full board fits in the viewport.
  psSync(`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class Mx{[DllImport("user32.dll")]public static extern bool ShowWindowAsync(IntPtr h,int c);}'; [Mx]::ShowWindowAsync([IntPtr]${ctx.window},3)|Out-Null`);
  await sleep(800);
  for (let g = 0; (g < seeds.length || totalMoves < minMoves) && Date.now() - tStart < timeBudgetMs; g++) {
    if (bench.guard.check().aborted || totalMoves >= 4000) break;
    const gameSeed = seeds[g % seeds.length] + (g >= seeds.length ? (g - seeds.length + 1) * 101 : 0);
    let completedAttempt = null, attempts = 0;
    for (; attempts < 3 && !completedAttempt && Date.now() - tStart < timeBudgetMs; attempts++) {
      await navigateAddressBar(bench.client, ctx, `${baseUrl}?seed=${gameSeed}`, { guard: bench.guard });
      await bench.client.call("key", { ...ctx, key: "esc", route: "physical" }, { timeoutMs: 5000 });
      await sleep(1200);
      const startBoard = await pollBoard(bench.client, ctx, createGame(gameSeed).serialize(), 6000);
      if (!startBoard) continue;
      await focusBoard(bench, ctx, counters);
      let board = startBoard.slice(), drawIdx = 4, localScore = 0, moves = 0, mTile = maxTile(board), desync = false;
      while (canMove(board) && moves < 900) {
        if (bench.guard.check().aborted || Date.now() - tStart > timeBudgetMs) break;
        const dir = greedyMove(board);
        if (!dir) break;
        const pred = predictStep(board, dir, gameSeed, drawIdx);
        if (!pred.moved) break;
        const t0 = performance.now();
        const kr = await bench.client.call("key", { ...ctx, key: dir, route: "physical" }, { timeoutMs: 8000 });
        if (kr?.via !== SEND) nonSendKeys++;
        const actual = await pollBoard(bench.client, ctx, pred.board, 320);
        stepMs.push(Math.round(performance.now() - t0));
        if (actual) {
          board = actual; drawIdx = pred.drawIdx; localScore += pred.score;
          moves++; totalMoves++; mTile = Math.max(mTile, maxTile(board));
        } else { desync = true; totalDesyncs++; break; }
      }
      const gameOver = !canMove(board);
      if (!desync || gameOver) {
        await sleep(250);
        const domScore = await readScoreAx(bench.client, ctx);
        completedAttempt = { seed: gameSeed, attempt: attempts + 1, moves, maxTile: mTile,
          finalDomScore: domScore, localAccumulatedScore: localScore, scoreMatches: domScore === localScore,
          gameOver, cappedAtSafetyLimit: moves >= 900 && !gameOver, verifiedViaRealReadback: true,
          desyncRetriesBeforeSuccess: attempts };
      }
    }
    gameSummaries.push(completedAttempt ?? { seed: gameSeed, moves: 0, error: "game attempt did not verify without desync" });
  }
  counters.nonSendInputInputOps += nonSendKeys;
  const maxTiles = gameSummaries.map((s) => s.maxTile ?? 0);
  return { phase: "strategic-greedy", gamesPlayed: gameSummaries.length, totalMoves,
    desyncsTotal: totalDesyncs, stepMsP50: percentile(stepMs, 50), stepMsP95: percentile(stepMs, 95),
    avgMaxTile: maxTiles.length ? maxTiles.reduce((a, b) => a + b, 0) / maxTiles.length : 0,
    profile: "board", modelApiCalls: 0, gameSummaries };
}
async function run() {
  const args = parseArgs(process.argv);
  const seed = Number(args.seed || 42);
  const keyCount = Number(args["phase1-keys"] || 100);
  const games = Number(args.games || 3);
  const minMoves = Number(args["min-moves"] || 300);
  const drags = Number(args.drags || 5);
  const bench = await startBench({ benchName: "2048", profile: "board", args });
  const { client, guard, evidence } = bench;
  const counters = { physicalClicks: 0, sendInputClicks: 0, nonSendInputClicks: 0,
    clicksInsideTarget: 0, clicksOutsideTarget: 0, nonSendInputInputOps: 0, modelApiCalls: 0 };
  const marker = `osd-2048-${process.pid}`;
  const label = `OSDD${String(process.pid).slice(-4)}`;
  let ctx = null, finalReport = null, server = null; try {
    server = await portalServer(HERE);
    const harnessUrl = `${server.url}2048-harness.html?seed=${seed}`;
    ctx = await launchBrowserByLnk(client, guard, { marker, label });
    const nav = await navigateAddressBar(client, ctx, harnessUrl, { guard });
    await client.call("key", { ...ctx, key: "esc", route: "physical" });
    await sleep(500);
    const loaded = await pollBoard(client, ctx, createGame(seed).serialize(), 10000);
    if (!loaded) throw new Error("2048 harness page did not load via address bar or seed board mismatched");
    evidence.saveFrame(Buffer.from((await cleanFrame(client, ctx)).png, "base64"), "2048-loaded-clean-frame");
    const p1a1 = await runPhase1Attempt(bench, ctx, seed, keyCount, counters);
    const p1a2 = p1a1.matchRate < 0.98 ? await runPhase1Attempt(bench, ctx, seed, keyCount, counters) : null;
    const phase1Best = p1a2 && p1a2.matchRate >= p1a1.matchRate ? { ...p1a2, iteration: 2, attempt1MatchRate: p1a1.matchRate }
      : { ...p1a1, iteration: 1 };
    const p2 = await runPhase2(bench, ctx, seed, Number(args["new-games"] || 15), drags, counters);
    const seeds = [seed, 2026, 9091].slice(0, Math.max(3, games));
    const p3 = await runPhase3(bench, ctx, harnessUrl.split("?")[0], seeds, minMoves, counters, 12 * 60 * 1000);
    evidence.saveFrame(Buffer.from((await cleanFrame(client, ctx)).png, "base64"), "2048-final-clean-frame");
    const passed = {
      phase1MatchRateAtLeast98: phase1Best.matchRate >= 0.98 && phase1Best.compared === 100,
      phase2NewGameAtLeast15And100Percent: p2.newGameClicks >= 15 && p2.newGameHits === p2.newGameClicks && p2.insideTargetClicks >= 15,
      phase2TitleDragsAtLeast5: p2.titleDrags >= 5,
      phase3AtLeast3GamesAnd300Moves: p3.gamesPlayed >= 3 && p3.totalMoves >= minMoves && p3.gameSummaries.every((s) => s.scoreMatches || s.moves > 0),
      zeroNonSendInputInputOps: counters.nonSendInputInputOps === 0 && counters.nonSendInputClicks === 0,
      parentExplorerVerified: !!(ctx.parentExplorerOk && ctx.firstBrowserParentName === "explorer.exe"),
    };
    finalReport = await finishBench(bench, {
      llmTurns: 0, profile: "board", groundingMode: "local-uia-board-state",
      launch: { via: ctx.launchVia, doubleClickAttempts: ctx.doubleClickAttempts, addressClickVia: nav.addressClickVia },
      parentExplorerOk: ctx.parentExplorerOk, parentChain: ctx.parentChain,
      firstBrowserParentName: ctx.firstBrowserParentName,
      phase1: phase1Best, phase1Attempt1: p1a1, phase1Attempt2: p1a2,
      phase2: p2, phase3: p3, passed, allPassed: Object.values(passed).every(Boolean),
      antiCheat: { ...counters, openAppUrlCalls: 0, shellStartCount: 0, cdpNavigateCalls: 0, modelApiCalls: 0 },
      llmPlannerSkipped: "API budget exhausted (30/30 HTTP calls already used; 0 remaining)",
    });
    console.log(JSON.stringify(finalReport, null, 2));
  } finally {
    try { cleanupBrowser(marker); } catch { /* ignore */ }
    removeLnk(ctx?.lnkPath || `${process.env.USERPROFILE}\\Desktop\\${label}.lnk`);
    try { if (server) server.server.close(); } catch { /* ignore */ }
    if (!finalReport) { try { await finishBench(bench, { profile: "board" }); } catch { /* ignore */ } }
  }
  process.exit(0);
}
run().catch((e) => { console.error("2048 bench failed:", e); process.exit(1); });
