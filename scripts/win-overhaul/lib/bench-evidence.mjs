// Bench evidence pack: per-run directory, timeline.jsonl, misses.jsonl (Lane 9 SFT schema),
// clean/crosshair PNGs, S3 efficiency aggregates (median/p95 task & step latency, hit rates,
// zero-LLM local grounding labels), and motion scores. Pure local, no external API.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { decodePng, encodePng } from "../../../src/executor/native/png.js";

export function percentile(sorted, p) {
  const n = sorted.length;
  if (!n) return 0;
  if (n === 1) return sorted[0];
  const idx = Math.min(n - 1, Math.ceil((p / 100) * n) - 1); // nearest-rank
  return sorted[idx];
}
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const sorted = (arr) => [...arr].sort((a, b) => a - b);

export function defaultStateDir() {
  return process.env.CODESKYDIVE_STATE_DIR || path.join(os.homedir(), "AppData", "Local", "codeSkydive");
}

// Draw a crosshair (white center, red outline) at an image-coordinate point onto a decoded image.
function drawCrosshair(img, x, y) {
  const len = 12, thick = 2;
  const put = (px, py, col) => {
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) return;
    const d = (py * img.width + px) * 4;
    img.data[d] = col[0]; img.data[d + 1] = col[1]; img.data[d + 2] = col[2]; img.data[d + 3] = 255;
  };
  for (let i = -len; i <= len; i++) {
    for (let t = 0; t < thick; t++) {
      put(x + i, y + t, [255, 40, 40]); put(x + t, y + i, [255, 40, 40]);
      put(x + i, y - t, [255, 40, 40]); put(x - t, y + i, [255, 40, 40]);
    }
  }
  for (let i = -len + 3; i <= len - 3; i++) {
    put(x + i, y, [255, 255, 255]); put(x, y + i, [255, 255, 255]);
  }
}

export function openRun({ benchName, stateDir = defaultStateDir(), profile = "precision",
  groundingMode = "local-som-mark", runTimestamp }) {
  const ts = runTimestamp || new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(stateDir, "overhaul-bench", ts, benchName);
  fs.mkdirSync(dir, { recursive: true });
  const timelinePath = path.join(dir, "timeline.jsonl");
  const missesPath = path.join(dir, "misses.jsonl");
  fs.writeFileSync(timelinePath, "");
  fs.writeFileSync(missesPath, "");

  const tasks = [];
  const stepMs = [], modelMs = [], localExecMs = [];
  let retries = 0, aborts = 0, abortReason = null;
  let llmCalls = 0;
  const motionScores = [];
  let contactSheet = null;
  let missCount = 0;
  let finalReport = null;

  const appendJsonl = (file, obj) => fs.appendFileSync(file, JSON.stringify(obj) + "\n");

  return {
    dir,
    benchName,
    get profile() { return profile; },
    get groundingMode() { return groundingMode; },

    recordAction(e) {
      const rec = {
        ts: new Date().toISOString(), op: e.op, args: e.args ?? {}, via: e.via ?? null,
        effect: e.effect ?? null, changed_ratio: e.changed_ratio ?? null,
        verified: e.verified ?? null, point: e.point ?? null,
        ms: Math.round(e.ms ?? 0), modelMs: Math.round(e.modelMs ?? 0),
        localExecMs: Math.round(e.localExecMs ?? 0),
      };
      stepMs.push(rec.ms); modelMs.push(rec.modelMs); localExecMs.push(rec.localExecMs);
      appendJsonl(timelinePath, rec);
      return rec;
    },

    // Lane 9 SFT misses schema. Coordinates are normalized to frame image pixel space.
    recordMiss(entry) {
      const imgW = entry.imageWidth, imgH = entry.imageHeight;
      const miss = {
        ts: new Date().toISOString(), bench: entry.bench ?? benchName,
        pngPath: entry.pngPath ?? null, crosshairPngPath: entry.crosshairPngPath ?? null,
        intendedTarget: entry.intendedTarget ?? null,
        actualPoint: entry.actualPoint ?? null,
        space: "source",
        screenOrigin: entry.screenOrigin ?? [0, 0],
        imageWidth: imgW ?? null, imageHeight: imgH ?? null,
        convention: "pixels",
      };
      appendJsonl(missesPath, miss);
      return miss;
    },

    // Persist a miss with a real clean frame PNG plus a crosshair overlay at the attempted point,
    // and fill the Lane 9 SFT schema (bbox [x,y,w,h] in frame px; source space). Importer skips
    // records whose PNG is missing, so both files are written before the record is appended.
    recordMissWithFrame({ pngBuf, intendedTarget, actualPoint, label, bench }) {
      const img = decodePng(pngBuf);
      const n = missCount++;
      const cleanPath = path.join(dir, `miss-${n}.png`);
      fs.writeFileSync(cleanPath, pngBuf);
      const tgt = intendedTarget ? {
        bbox: intendedTarget.bbox,
        center: intendedTarget.center ?? (intendedTarget.bbox
          ? [intendedTarget.bbox[0] + intendedTarget.bbox[2] / 2,
             intendedTarget.bbox[1] + intendedTarget.bbox[3] / 2] : null),
        label: label ?? intendedTarget.label ?? "target",
      } : null;
      const center = tgt?.center ?? actualPoint;
      let crossPath = null;
      if (center) {
        const overlay = decodePng(pngBuf);
        drawCrosshair(overlay, Math.round(center[0]), Math.round(center[1]));
        crossPath = path.join(dir, `miss-${n}-crosshair.png`);
        fs.writeFileSync(crossPath, encodePng(overlay));
      }
      const miss = {
        ts: new Date().toISOString(), bench: bench ?? benchName,
        pngPath: cleanPath, crosshairPngPath: crossPath,
        intendedTarget: tgt, actualPoint: actualPoint ?? null,
        space: "source", screenOrigin: [0, 0],
        imageWidth: img.width, imageHeight: img.height, convention: "pixels",
      };
      appendJsonl(missesPath, miss);
      return miss;
    },

    saveFrame(pngBuf, baseName) {
      const p = path.join(dir, `${baseName}.png`);
      fs.writeFileSync(p, pngBuf);
      return p;
    },

    // Crosshair overlay on a copy of the frame; point is already in frame image coords.
    saveCrosshair(pngBuf, point, baseName) {
      const img = decodePng(pngBuf);
      drawCrosshair(img, Math.round(point[0]), Math.round(point[1]));
      const p = path.join(dir, `${baseName}-crosshair.png`);
      fs.writeFileSync(p, encodePng(img));
      return p;
    },

    savePng(buf, name) {
      const p = path.join(dir, name);
      fs.writeFileSync(p, buf);
      return p;
    },

    recordTask(t) {
      tasks.push({ ok: !!t.ok, firstTry: !!t.firstTry, zeroRetry: !!t.zeroRetry,
        finalPass: !!t.finalPass, ms: Math.round(t.ms ?? 0) });
      if (t.retries) retries += t.retries;
      if (t.abort) { aborts++; abortReason = t.abortReason ?? "abort"; }
    },
    addLlmCalls(n) { llmCalls += n; },
    addMotionScore(v) { motionScores.push(Number(v)); },
    setContactSheet(p) { contactSheet = p; },
    setAbort(reason) { aborts++; abortReason = reason; },

    finalize(extra = {}) {
      if (finalReport) return finalReport;
      const n = tasks.length;
      const ok = tasks.filter((t) => t.ok).length;
      const firstTry = tasks.filter((t) => t.firstTry).length;
      const zeroRetry = tasks.filter((t) => t.zeroRetry).length;
      const finalPass = tasks.filter((t) => t.finalPass).length;
      const taskTimes = tasks.map((t) => t.ms);
      const report = {
        bench: benchName, profile, groundingMode,
        runDir: dir, finishedAt: new Date().toISOString(),
        denominators: { tasks: n, actions: stepMs.length, misses: fs.readFileSync(missesPath, "utf8").trim().split("\n").filter(Boolean).length },
        successRate: n ? ok / n : 0,
        firstTryHitRate: n ? firstTry / n : 0,
        zeroRetryPassRate: n ? zeroRetry / n : 0,
        finalPassRate: n ? finalPass / n : 0,
        retries, aborts, abortReason,
        llmCalls, llmCallsPerTask: n ? llmCalls / n : 0,
        taskMsP50: percentile(sorted(taskTimes), 50),
        taskMsP95: percentile(sorted(taskTimes), 95),
        meanTaskMs: mean(taskTimes),
        stepMsP50: percentile(sorted(stepMs), 50),
        stepMsP95: percentile(sorted(stepMs), 95),
        modelMsP50: percentile(sorted(modelMs), 50),
        modelMsP95: percentile(sorted(modelMs), 95),
        localExecMsP50: percentile(sorted(localExecMs), 50),
        localExecMsP95: percentile(sorted(localExecMs), 95),
        motionScores, contactSheet,
        ...extra,
      };
      fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 2));
      finalReport = report;
      return report;
    },
  };
}
