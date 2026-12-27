// Offline unit verification for the `--misses` corrective-sample import.
//
//   node bench/windows-grounding/test-import-misses.mjs
//
// Writes two valid miss rows + one missing-PNG row + one dimension-less row to
// a temp dir with a tiny valid PNG, then asserts: accepted/skipped counts,
// norm1000 center mapping, qwen-vl bbox mapping, hard-negative metadata, and
// that existing synthetic samples still export the expected row counts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RgbaBuffer } from "./canvas.mjs";
import { encodePng } from "./png-encode.mjs";
import { loadMissRecords, normalizeMisses } from "./import-misses.mjs";
import { convertToSft } from "./export-sft.mjs";

function assert(cond, msg) { if (!cond) throw new Error(`assertion failed: ${msg}`); }

function pointTag(content) {
  const m = content.match(/<point>(\d+) (\d+)<\/point>/);
  assert(m, `norm1000 tag missing: ${content}`);
  return [Number(m[1]), Number(m[2])];
}

function boxTag(content) {
  const m = content.match(/<\|box_start\|>\((\d+),(\d+)\),\((\d+),(\d+)\)<\|box_end\|>/);
  assert(m, `qwen-vl tag missing: ${content}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
}

export function runMissesImportTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osd-misses-"));
  try {
    // Tiny valid PNG: 100 x 80, plain background.
    const png = new RgbaBuffer(100, 80);
    const pngPath = path.join(tmp, "frame.png");
    fs.writeFileSync(pngPath, encodePng(100, 80, png.data));

    const records = [
      // Row 1: source-space coords, dimensions given, center + bbox explicit.
      {
        ts: "2026-12-25T01:00:00Z", bench: "calculator", pngPath,
        intendedTarget: { bbox: [10, 20, 30, 40], center: [25, 40], label: "5" },
        actualPoint: [80, 80], space: "source", imageWidth: 100, imageHeight: 80,
      },
      // Row 2: screen-space coords, shifted back by screenOrigin.
      {
        ts: "2026-12-25T01:01:00Z", bench: "2048", pngPath,
        intendedTarget: { bbox: [110, 70, 30, 40], center: [125, 90], label: "+" },
        actualPoint: [200, 120], space: "screen", screenOrigin: [100, 50],
        imageWidth: 100, imageHeight: 80,
      },
      // Row 3: dimensions given but PNG file missing -> skipped.
      {
        bench: "video", pngPath: path.join(tmp, "nope.png"),
        intendedTarget: { bbox: [0, 0, 20, 20], center: [10, 10], label: "play" },
        actualPoint: [5, 5], space: "source", imageWidth: 100, imageHeight: 80,
      },
      // Row 4: no dimensions and no image -> skipped.
      {
        bench: "video", pngPath: path.join(tmp, "nope2.png"),
        intendedTarget: { bbox: [0, 0, 20, 20], center: [10, 10], label: "skip" },
      },
      // Row 5: dimensions read from the PNG header (no imageWidth/Height).
      {
        bench: "calculator", pngPath,
        intendedTarget: { bbox: [0, 0, 20, 20], center: [10, 10], label: "7" },
        actualPoint: [60, 60], space: "source",
      },
    ];
    const missesPath = path.join(tmp, "misses.jsonl");
    fs.writeFileSync(missesPath, records.map((r) => JSON.stringify(r)).join("\n") + "\n");

    // Directory load also picks up the file; records count must match.
    const dirRecords = loadMissRecords(tmp);
    const fileRecords = loadMissRecords(missesPath);
    assert(dirRecords.length === records.length, `dir load ${dirRecords.length} != ${records.length}`);
    assert(fileRecords.length === records.length, "file load count mismatch");

    const { samples, skipped } = normalizeMisses(dirRecords);
    assert(samples.length === 3, `accepted ${samples.length} != 3`);
    assert(skipped === 2, `skipped ${skipped} != 2`);

    // Row 1 and 2 map to the same frame-relative target: bbox [10,20,40,60],
    // center [25,40]; row 5 center [10,10] on a 100x80 frame.
    const expected = [
      { bbox: [10, 20, 40, 60], center: [25, 40], norm: [250, 500], neg: [80, 80], label: "5" },
      { bbox: [10, 20, 40, 60], center: [25, 40], norm: [250, 500], neg: [100, 70], label: "+" },
      { bbox: [0, 0, 20, 20], center: [10, 10], norm: [100, 125], neg: [60, 60], label: "7" },
    ];

    for (const format of ["norm1000", "qwen-vl"]) {
      for (const layout of ["swift", "llamafactory"]) {
        const records = convertToSft(samples, { format, layout });
        assert(records.length === samples.length, "miss record count mismatch");
        records.forEach((rec, i) => {
          const want = expected[i];
          const userText = rec.messages[1].content.find((c) => c.type === "text").text;
          assert(userText === `Click the "${want.label}" target`, `prompt wrong: ${userText}`);
          const answer = rec.messages[2].content;
          if (format === "norm1000") {
            assert(JSON.stringify(pointTag(answer)) === JSON.stringify(want.norm), `norm1000 ${answer}`);
          } else {
            assert(JSON.stringify(boxTag(answer)) === JSON.stringify(want.bbox), `bbox ${answer}`);
          }
          assert(rec.metadata?.source === "miss", "metadata source=miss");
          assert(JSON.stringify(rec.metadata?.hardNegative?.point) === JSON.stringify(want.neg),
            `hard-negative point mismatch: ${JSON.stringify(rec.metadata?.hardNegative)}`);
          if (layout === "swift") assert(rec.images?.length === 1, "swift lists image");
        });
      }
    }

    // Existing synthetic samples still export intact; merging misses appends
    // corrective samples without disturbing the base SFT conversion.
    const synthetic = Array.from({ length: 24 }, (_, i) => ({
      image: `synth-${i}.png`, instruction: `Click ${i}`,
      bbox: [0, 0, 10, 10], point: [5, 5], screen_size: [100, 80],
    }));
    for (const format of ["norm1000", "qwen-vl"]) {
      for (const layout of ["swift", "llamafactory"]) {
        const merged = convertToSft([...synthetic, ...samples], { format, layout });
        assert(merged.length === 27, `merged rows ${merged.length} != 27`);
      }
    }

    return { accepted: samples.length, skipped, merged: 27 };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Standalone entry point.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const summary = runMissesImportTest();
    console.log(JSON.stringify({ ok: true, misses: summary }, null, 2));
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
}
