// Pure local text matching between an instruction and a merged UIA/OCR target list (contract v2
// section 6.2). No model, no network: normalization, exact/prefix/contains overlap, a normalized
// Levenshtein similarity, a light role-mismatch penalty, and deterministic EN/ZH spatial-hint
// reweighting. An unambiguous hit needs score >= 0.90 and a >= 0.15 margin over the runner-up.
//
// Targets are `{id, text, role, box:[x0,y0,x1,y1], center, source, ...}`.

const PUNCT = /[\p{P}\p{S}]+/gu;
// Operator glyphs are meaningful UI labels on calculators/keypads and must not be stripped to "".
const OP_CHARS = new Set([..."+-=×÷*/%.±√"]);

/** Lowercase, strip non-operator punctuation/symbols, collapse whitespace. */
export function normalizeText(s) {
  const pre = String(s ?? "").toLowerCase()
    .replace(/＋/g, "+").replace(/－/g, "-").replace(/＝/g, "=").replace(/％/g, "%");
  return pre.replace(PUNCT, (m) => (m.split("").some((ch) => OP_CHARS.has(ch)) ? m.split("").filter((ch) => OP_CHARS.has(ch)).join("") : " "))
    .replace(/\s+/g, " ")
    .trim();
}

const CN_DIGITS = { "零": "0", "一": "1", "二": "2", "两": "2", "三": "3", "四": "4", "五": "5", "六": "6", "七": "7", "八": "8", "九": "9" };
const CN_NUM_CHARS = "零一二两三四五六七八九十";
const OP_ALIASES = {
  "+": "+", "加": "+", "加号": "+", "plus": "+",
  "-": "-", "减": "-", "减号": "-", "minus": "-", "−": "-",
  "=": "=", "等于": "=", "等号": "=", "equal": "=", "equals": "=",
  "×": "×", "*": "×", "乘": "×", "乘以": "×", "乘号": "×", "multiply": "×",
  "÷": "÷", "/": "÷", "除": "÷", "除以": "÷", "除号": "÷", "divide": "÷",
  ".": ".", "小数点": ".", "decimal": ".",
};

// Strip UI chrome nouns ("按钮", "button") and leading "数字"/"number" before digits for label comparison.
function coreLabel(s) {
  const raw = String(s ?? "")
    .replace(/数字\s*(?=[0-9零一二两三四五六七八九十])/g, " ")
    .replace(/(?:^|\s)number\s+(?=[0-9])/gi, " ")
    .replace(/(按钮|按键|图标|选项|\bbutton\b|\bicon\b|\bbtn\b)/gi, " ");
  const n = normalizeText(raw);
  if (n === "十") return "10";
  return n.split("").map((ch) => (CN_NUM_CHARS.includes(ch) && ch !== "十" && CN_DIGITS[ch] ? CN_DIGITS[ch] : ch)).join("");
}

function canonOperator(s) {
  return OP_ALIASES[s] ?? null;
}

/** Edit distance between two strings. */
export function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev.splice(0, n + 1, ...cur);
  }
  return prev[n];
}

/** Levenshtein similarity in [0,1]. */
export function similarity(a, b) {
  if (!a || !b) return 0;
  const dist = levenshtein(a, b);
  return 1 - dist / Math.max(a.length, b.length);
}

// Spatial hint phrases, EN then ZH (Simplified then Traditional where they differ).
const HINT_PHRASES = {
  "top-right": ["top-right", "右上角", "右上", "右上角"],
  "top-left": ["top-left", "左上角", "左上"],
  "bottom-right": ["bottom-right", "右下角", "右下"],
  "bottom-left": ["bottom-left", "左下角", "左下"],
  "left": ["left", "左边", "左侧", "左面"],
  "right": ["right", "右边", "右侧", "右面"],
  "center": ["center", "middle", "中间", "居中"],
  "top": ["top", "topmost", "上方", "顶部", "上面"],
  "bottom": ["bottom", "下方", "底部", "下面"],
};

/** Detect a spatial region phrase in the raw instruction, and return `{hint, cleanedTarget}`. */
export function detectSpatialHint(target) {
  let text = String(target ?? "");
  let hint = null;
  for (const [region, phrases] of Object.entries(HINT_PHRASES)) {
    const hit = phrases.find((p) => text.toLowerCase().includes(p.toLowerCase()));
    if (hit) { hint = region; text = text.toLowerCase().replace(hit.toLowerCase(), " "); break; }
  }
  return { hint, cleanedTarget: text.replace(/\s+/g, " ").trim() };
}

function regionOf(box) {
  if (!box) return null;
  const [x0, y0, x1, y1] = box;
  return { fx: (x0 + x1) / 2, fy: (y0 + y1) / 2 };
}

function hintMatches(hint, box, frameWidth = 0, frameHeight = 0) {
  const r = regionOf(box);
  if (!hint || !r) return false;
  const fx = frameWidth > 0 ? r.fx / frameWidth : r.fx;
  const fy = frameHeight > 0 ? r.fy / frameHeight : r.fy;
  switch (hint) {
    case "top-right": return fx >= 0.5 && fy < 0.5;
    case "top-left": return fx < 0.5 && fy < 0.5;
    case "bottom-right": return fx >= 0.5 && fy >= 0.5;
    case "bottom-left": return fx < 0.5 && fy >= 0.5;
    case "left": return fx < 0.4;
    case "right": return fx >= 0.6;
    case "center": return fx >= 0.35 && fx < 0.65 && fy >= 0.35 && fy < 0.65;
    case "top": return fy < 0.5;
    case "bottom": return fy >= 0.5;
    default: return false;
  }
}

function pairScore(q, c) {
  if (!q || !c) return 0;
  if (q === c) return 1.0;
  if (c.startsWith(q) || q.startsWith(c)) return 0.95;
  if (c.includes(q)) return Number(Math.min(0.88, 0.5 + 0.35 * (q.length / c.length)).toFixed(4));
  // Fuzzy similarity alone stays below the 0.90 auto-click threshold.
  return Number(Math.min(0.8, similarity(q, c) * 0.85).toFixed(4));
}

function textScore(targetNorm, candidate) {
  const cand = normalizeText(candidate);
  if (!targetNorm || !cand) return 0;
  const qCore = coreLabel(targetNorm), cCore = coreLabel(candidate);
  const qOp = canonOperator(qCore), cOp = canonOperator(cCore);
  if (qOp && cOp && qOp === cOp) return 1.0;
  return Math.max(pairScore(targetNorm, cand), pairScore(qCore, cCore), pairScore(targetNorm, cCore), pairScore(qCore, cand));
}

/**
 * Rank targets against the instruction.
 * @returns {{hit:boolean, score:number, runnerUpScore:number, ambiguous:boolean, candidates:Array}}
 */
export function matchLocalText(target, localTargets, opts = {}) {
  const { rolePenalty = 0.8, hintBonus = 0.2, minScore = 0.9, margin = 0.15 } = opts;
  const { hint, cleanedTarget } = detectSpatialHint(target);
  const targetNorm = normalizeText(cleanedTarget || target);

  const scored = (localTargets ?? []).map((t) => {
    let rawScore = textScore(targetNorm, t.text);
    const roleMismatch = opts.role && t.role && t.role !== opts.role;
    if (roleMismatch) rawScore *= rolePenalty;
    // Keep bonus unclamped in rawScore so spatial/role hints can outrank an identical text match (1.0);
    // margin is computed on rawScore before reporting the normalized 0..1 score to callers.
    if (hintMatches(hint, t.box, Number(opts.frameWidth) || 0, Number(opts.frameHeight) || 0)) rawScore += hintBonus;
    return { ...t, rawScore: Number(rawScore.toFixed(4)), score: Number(Math.min(1, rawScore).toFixed(4)) };
  }).sort((a, b) => b.rawScore - a.rawScore);

  const top = scored[0];
  const runner = scored[1];
  const score = top?.score ?? 0;
  const runnerUp = runner?.score ?? 0;
  const unambiguous = top != null && top.rawScore >= minScore && (top.rawScore - (runner?.rawScore ?? 0)) >= margin;
  const clean = scored.map(({ rawScore, ...rest }) => rest);
  return {
    hit: unambiguous,
    score,
    runnerUpScore: runnerUp,
    ambiguous: !unambiguous,
    candidates: clean.slice(0, 5),
  };
}
