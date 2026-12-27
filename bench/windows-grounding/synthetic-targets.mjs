// Synthetic desktop-UI grounding target generator for the Windows grounding bench.
//
// Pure Node ESM, zero external dependencies: renders raw RGBA scenes with the
// local canvas/PNG helper modules, writes PNGs and a ScreenSpot-style
// `annotations.jsonl`. Deterministic seeded PRNG so benchmarks are reproducible.
//
// CLI:
//   node bench/windows-grounding/synthetic-targets.mjs --count 60 --out bench/windows-grounding/out/synthetic [--seed 42]
//
// Exported pure functions:
//   generateSyntheticSample(opts) -> { id, image: Buffer, annotation }
//   generateSyntheticDataset({ count, seed, outDir }) -> { samples, annotations }
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RgbaBuffer, hex } from "./canvas.mjs";
import { encodePng } from "./png-encode.mjs";
import { drawText, textWidth } from "./ui-font.mjs";

export const RESOLUTIONS = [
  [1280, 720],
  [1920, 1080],
  [2560, 1440],
];
export const DPI_SCALES = [1.0, 1.25, 1.5];

const LABELS = {
  calculator: {
    en: ["7", "8", "9", "÷", "4", "5", "6", "×", "1", "2", "3", "−", "0", ".", "+", "=", "C", "BK"],
    zh: ["七", "八", "九", "÷", "四", "五", "六", "×", "一", "二", "三", "−", "0", ".", "+", "=", "清除", "退格"],
  },
  settings: {
    en: ["Display", "Sound", "Network", "Privacy", "Accounts", "Notifications", "Bluetooth", "Storage", "About"],
    zh: ["显示", "声音", "网络", "隐私", "账户", "通知", "蓝牙", "存储", "关于"],
  },
  browser: {
    en: ["Back", "Forward", "Refresh", "Home", "Search", "Favorites", "New Tab", "Downloads"],
    zh: ["后退", "前进", "刷新", "主页", "搜索", "收藏", "新标签", "下载"],
  },
  editor: {
    en: ["File", "Edit", "View", "Format", "Help", "Save", "Undo", "Redo", "Cut", "Copy", "Paste"],
    zh: ["文件", "编辑", "视图", "格式", "帮助", "保存", "撤销", "重做", "剪切", "复制", "粘贴"],
  },
};

const TEMPLATES = {
  en: {
    button: (l) => `Click the "${l}" button`,
    menu: (l) => `Open the "${l}" menu`,
    toolbar: (l) => `Press the "${l}" toolbar button`,
    icon: (l) => `Select the "${l}" icon`,
    text: (l) => `Click the "${l}" item`,
  },
  zh: {
    button: (l) => `点击“${l}”按钮`,
    menu: (l) => `打开“${l}”菜单`,
    toolbar: (l) => `按一下“${l}”工具栏按钮`,
    icon: (l) => `选择“${l}”图标`,
    text: (l) => `点击“${l}”条目`,
  },
};

const PALETTES = {
  light: { bg: "#f3f4f6", bar: "#e5e7eb", panel: "#ffffff", text: "#111827", accent: "#2563eb", button: "#ffffff", outline: "#d1d5db", tool: "#eef0f3", muted: "#6b7280" },
  dark: { bg: "#121316", bar: "#1c1d21", panel: "#1e2025", text: "#e5e7eb", accent: "#60a5fa", button: "#26282f", outline: "#3a3d46", tool: "#1a1b1f", muted: "#9ca3af" },
};

function hashSeed(str) {
  let h = 1779033703;
  for (const c of String(str)) { h = Math.imul(h ^ c.charCodeAt(0), 3432918353); h = h >>> 0; h = Math.imul(h ^ (h >>> 13), 4690587787); }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }

function labelFor(lang, scene, rng) { return pick(rng, LABELS[scene][lang]); }

// Renders one scene; returns the drawn clickable controls.
function renderScene(canvas, scene, theme, lang, rng, dpi) {
  const pal = PALETTES[theme];
  const W = canvas.width;
  const H = canvas.height;
  const pad = Math.round(12 * dpi);
  const barH = Math.round(40 * dpi);
  const controls = [];

  // Title bar + window dots.
  canvas.fillRect(0, 0, W, barH, hex(pal.bar));
  drawText(canvas, pad, Math.round(barH / 2 - 6 * dpi), scene.toUpperCase(), hex(pal.text), Math.max(1, Math.round(dpi * 1.4)));
  for (let i = 0; i < 3; i++) canvas.dot(W - pad - 26 * dpi + i * 22 * dpi, Math.round(barH / 2 - 3 * dpi), Math.round(6 * dpi), hex(pal.muted));

  const rows = LABELS[scene][lang];
  let y = barH + pad;

  if (scene === "editor") {
    // Dense menu bar.
    const menuItems = rows.slice(0, 6);
    let mx = pad;
    for (const label of menuItems) {
      const mw = Math.round(textWidth(label, dpi) + 18 * dpi);
      canvas.roundedRect(mx, y, mw, Math.round(28 * dpi), Math.round(6 * dpi), hex(pal.panel));
      drawText(canvas, mx + 9 * dpi, y + 9 * dpi, label, hex(pal.text), Math.max(1, Math.round(dpi)));
      controls.push({ x: mx, y, w: mw, h: Math.round(28 * dpi), label, group: "menu" });
      mx += mw + 8 * dpi;
    }
    y += Math.round(40 * dpi);
    // Toolbar buttons with text.
    const toolItems = rows.slice(6);
    let tx = pad;
    for (const label of toolItems) {
      const tw = Math.round(textWidth(label, dpi) + 24 * dpi);
      canvas.borderedRect(tx, y, tw, Math.round(38 * dpi), Math.round(8 * dpi), hex(pal.outline), hex(pal.button));
      drawText(canvas, tx + 12 * dpi, y + 13 * dpi, label, hex(pal.text), Math.max(1, Math.round(dpi)));
      controls.push({ x: tx, y, w: tw, h: Math.round(38 * dpi), label, group: "toolbar" });
      tx += tw + 10 * dpi;
    }
    y += Math.round(56 * dpi);
    // Body text rows (text-group targets).
    for (let i = 0; i < 5; i++) {
      const rh = Math.round(26 * dpi);
      canvas.fillRect(pad, y, W - pad * 2, rh, hex(pal.panel));
      drawText(canvas, pad + 12 * dpi, y + 9 * dpi, `Line ${i + 1}`, hex(pal.muted), Math.max(1, Math.round(dpi)));
      controls.push({ x: pad, y, w: W - pad * 2, h: rh, label: `Line ${i + 1}`, group: "text" });
      y += rh + 10 * dpi;
    }
  } else if (scene === "browser") {
    // Toolbar: nav icon buttons + address bar.
    const nav = rows.slice(0, 4);
    let tx = pad;
    for (const label of nav) {
      const bw = Math.round(40 * dpi);
      canvas.borderedRect(tx, y, bw, Math.round(38 * dpi), Math.round(8 * dpi), hex(pal.outline), hex(pal.button));
      canvas.dot(tx + Math.round(16 * dpi), y + Math.round(16 * dpi), Math.round(8 * dpi), hex(pal.accent));
      controls.push({ x: tx, y, w: bw, h: Math.round(38 * dpi), label, group: "icon" });
      tx += bw + 10 * dpi;
    }
    const addrW = W - tx - pad;
    canvas.roundedRect(tx, y, addrW, Math.round(38 * dpi), Math.round(8 * dpi), hex(pal.panel));
    drawText(canvas, tx + 12 * dpi, y + 13 * dpi, "example.com", hex(pal.muted), Math.max(1, Math.round(dpi)));
    y += Math.round(56 * dpi);
    // Content cards.
    const cards = rows.slice(4);
    for (const label of cards) {
      const ch = Math.round(54 * dpi);
      canvas.roundedRect(pad, y, W - pad * 2, ch, Math.round(10 * dpi), hex(pal.panel));
      drawText(canvas, pad + 16 * dpi, y + 18 * dpi, label, hex(pal.text), Math.max(1, Math.round(dpi)));
      controls.push({ x: pad, y, w: W - pad * 2, h: ch, label, group: "text" });
      y += ch + 12 * dpi;
    }
  } else if (scene === "settings") {
    // Sidebar list (text group) + right cards (button group).
    const sideW = Math.round(230 * dpi);
    for (const label of rows) {
      const rh = Math.round(40 * dpi);
      canvas.roundedRect(pad, y, sideW, rh, Math.round(8 * dpi), hex(pal.panel));
      drawText(canvas, pad + 14 * dpi, y + 13 * dpi, label, hex(pal.text), Math.max(1, Math.round(dpi)));
      controls.push({ x: pad, y, w: sideW, h: rh, label, group: "text" });
      y += rh + 10 * dpi;
    }
    let ry = barH + pad;
    for (let i = 0; i < 4; i++) {
      const cw = W - sideW - pad * 3;
      const ch = Math.round(70 * dpi);
      canvas.roundedRect(sideW + pad * 2, ry, cw, ch, Math.round(10 * dpi), hex(pal.panel));
      canvas.roundedRect(sideW + pad * 2 + 16 * dpi, ry + Math.round(18 * dpi), Math.round(34 * dpi), Math.round(34 * dpi), Math.round(8 * dpi), hex(pal.accent));
      ry += ch + 12 * dpi;
    }
  } else {
    // Calculator: display strip + 4x5 button grid centered.
    const dispH = Math.round(60 * dpi);
    canvas.roundedRect(pad, y, W - pad * 2, dispH, Math.round(10 * dpi), hex(pal.panel));
    drawText(canvas, W - pad - Math.round(120 * dpi), y + Math.round(22 * dpi), "0", hex(pal.text), Math.max(1, Math.round(dpi * 1.6)));
    y += dispH + pad;
    const grid = rows.slice(0, 16);
    const cols = 4;
    const gap = Math.round(10 * dpi);
    const bw = Math.round((W - pad * 2 - gap * (cols - 1)) / cols);
    const bh = Math.round(54 * dpi);
    let gx = pad;
    let gy = y;
    for (let i = 0; i < grid.length; i++) {
      const label = grid[i];
      canvas.borderedRect(gx, gy, bw, bh, Math.round(10 * dpi), hex(pal.outline), hex(pal.button));
      drawText(canvas, gx + Math.round(bw / 2 - textWidth(label, dpi) / 2), gy + Math.round(bh / 2 - 7 * dpi), label, hex(pal.text), Math.max(1, Math.round(dpi * 1.3)));
      controls.push({ x: gx, y: gy, w: bw, h: bh, label, group: "button" });
      gx += bw + gap;
      if ((i + 1) % cols === 0) { gx = pad; gy += bh + gap; }
    }
  }
  return controls;
}

const INTERACTIVE_GROUPS = new Set(["button", "icon", "menu", "toolbar"]);
const ICON_GROUPS = new Set(["icon"]);

function kindFor(group) {
  const targetKind = ICON_GROUPS.has(group) ? "icon" : "text-label";
  const elementKind = INTERACTIVE_GROUPS.has(group) ? "interactive" : "text";
  const actionType = "click";
  return { elementKind, targetKind, actionType };
}

function makeAnnotation(opts, controls, imageName, idx) {
  const group = pick(opts.rng, ["icon", "text", "menu", "toolbar", "button"]);
  const pool = controls.filter((c) => c.group === group || group === "button");
  const target = (pool.length ? pool : controls)[Math.floor(opts.rng() * (pool.length ? pool.length : controls.length))];
  const bbox = [Math.round(target.x), Math.round(target.y), Math.round(target.x + target.w), Math.round(target.y + target.h)];
  const point = [Math.round((bbox[0] + bbox[2]) / 2), Math.round((bbox[1] + bbox[3]) / 2)];
  const template = TEMPLATES[opts.lang][target.group] ?? TEMPLATES[opts.lang].button;
  const dense = controls.slice(0, 30).map((c) => ({
    bbox: [Math.round(c.x), Math.round(c.y), Math.round(c.x + c.w), Math.round(c.y + c.h)],
    label: c.label,
    role: c.group,
  }));
  const kind = kindFor(target.group);
  return {
    id: `${opts.baseId}-${idx}`,
    image: imageName,
    instruction: template(target.label),
    bbox,
    point,
    screen_size: [opts.width, opts.height],
    platform: "windows",
    language: opts.lang,
    group: target.group,
    dpi_scale: opts.dpi,
    scene: opts.scene,
    theme: opts.theme,
    label: target.label,
    elementKind: kind.elementKind,
    targetKind: kind.targetKind,
    actionType: kind.actionType,
    dense,
  };
}

export function generateSyntheticSample(opts = {}) {
  const rng = mulberry32(opts.seed ?? 42);
  const [width, height] = opts.resolution ?? pick(rng, RESOLUTIONS);
  const theme = opts.theme ?? (rng() < 0.5 ? "light" : "dark");
  const lang = opts.lang ?? (rng() < 0.5 ? "en" : "zh");
  const scene = opts.scene ?? pick(rng, Object.keys(LABELS));
  const dpi = opts.dpi ?? pick(rng, DPI_SCALES);
  const canvas = new RgbaBuffer(width, height, hex(PALETTES[theme].bg));
  const controls = renderScene(canvas, scene, theme, lang, rng, dpi);
  const imageName = `sample-${opts.baseId ?? "s"}.png`;
  const annotation = makeAnnotation({ ...opts, rng, width, height, theme, lang, scene, dpi }, controls, imageName, 0);
  const image = encodePng(width, height, canvas.data);
  return { id: annotation.id, image, annotation };
}

export function generateSyntheticDataset({ count = 60, seed = 42, outDir = null } = {}) {
  const annotations = [];
  const images = [];
  for (let i = 0; i < count; i++) {
    const sample = generateSyntheticSample({ seed: seed + i, baseId: `sample-${String(i).padStart(4, "0")}` });
    images.push(sample);
    annotations.push(sample.annotation);
  }
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    for (const sample of images) {
      fs.writeFileSync(path.join(outDir, sample.annotation.image), sample.image);
    }
    fs.writeFileSync(path.join(outDir, "annotations.jsonl"), annotations.map((a) => JSON.stringify(a)).join("\n") + "\n");
  }
  return { samples: images, annotations };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const key = a.slice(2); out[key] = argv[++i]; }
  }
  return out;
}

// CLI entry point.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = parseArgs(process.argv);
  const count = Number(args.count ?? 60);
  const seed = Number(args.seed ?? 42);
  const outDir = args.out ?? path.join(__dirname, "out", "synthetic");
  const { annotations } = generateSyntheticDataset({ count, seed, outDir });
  console.log(JSON.stringify({ ok: true, count: annotations.length, outDir }));
}
