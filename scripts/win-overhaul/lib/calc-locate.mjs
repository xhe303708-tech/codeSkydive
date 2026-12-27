// Calculator button locator: press token -> Win11 Calculator AutomationId candidates. The driver
// resolves each candidate through the helper `element` op (UIA, read-only), then snaps to the
// nearest SoM mark; no ax-text blob matching, no UIA Invoke, no key/type into Calculator.
const DIGIT_ID = (d) => `num${d}Button`;

// press token -> primary AutomationId (exact, case-sensitive on the helper side).
export const AUTO_ID = {
  "+": "plusButton", "-": "minusButton", "−": "minusButton", "×": "multiplyButton",
  "÷": "divideButton", "=": "equalButton", ".": "decimalButton", "±": "negateButton",
  "%": "percentButton", "√": "squareRootButton", "1/x": "invertButton", "x²": "squareButton",
  "Backspace": "backSpaceButton", "CE": "clearEntryButton", "C": "clearButton",
  "MC": "clearMemoryButton", "MR": "memoryRecallButton", "M+": "memoryAddButton",
  "M-": "memorySubtractButton",
};

// Secondary AutomationId spellings tried only if the primary `element` lookup fails.
const FALLBACK = {
  Backspace: ["backspaceButton"],
  "=": ["equalButton"],
};

export function autoIds(press) {
  if (/^\d$/.test(press)) return [DIGIT_ID(press)];
  const primary = AUTO_ID[press];
  return [primary, ...(FALLBACK[press] ?? [])].filter(Boolean);
}

// Human label shown for a press in evidence / miss records.
export function pressLabel(press) {
  const map = { "+": "+", "-": "−", "×": "×", "÷": "÷", ".": ".", "=": "=", "±": "±",
    "√": "√", "1/x": "1/x", "x²": "x²", "Backspace": "Backspace", "CE": "CE", "C": "C",
    "MC": "MC", "MR": "MR", "M+": "M+", "M-": "M-" };
  return map[press] ?? press;
}

// Extract the numeric value from a CalculatorResults UIA Name such as "显示为 148" /
// "Display is -5" / "1,234.56". Handles Unicode minus, thousands commas, scientific E+/- .
export function parseResultLabel(label) {
  if (label == null) return null;
  const s = String(label).replace(/[−–—]/g, "-").replace(/[,\s ]/g, "");
  const m = s.match(/[-+]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
  if (!m) return null;
  const v = Number(m[0]);
  return Number.isFinite(v) ? v : null;
}

// SoM frame marks carry UIA Name as label (e.g. Chinese "七", "加", "平方根"). Exact-label lookup
// only (never substring, so "平方" never matches "平方根" and containers never match buttons).
export const SOM_ALIASES = {
  "0": ["0", "零", "zero"], "1": ["1", "一", "one"], "2": ["2", "二", "two"],
  "3": ["3", "三", "three"], "4": ["4", "四", "four"], "5": ["5", "五", "five"],
  "6": ["6", "六", "six"], "7": ["7", "七", "seven"], "8": ["8", "八", "eight"],
  "9": ["9", "九", "nine"],
  "+": ["+", "加", "plus"], "-": ["-", "−", "减", "minus"],
  "×": ["×", "*", "乘以", "multiply"], "÷": ["÷", "/", "除以", "divide"],
  "=": ["=", "等于", "equals"], ".": [".", "十进制分隔符", "小数点", "decimal"],
  "√": ["√", "平方根", "square root"], "1/x": ["1/x", "倒数", "reciprocal"],
  "x²": ["x²", "平方", "square"], "±": ["±", "正负", "negate"],
  "Backspace": ["backspace", "删除", "退格"], "CE": ["ce", "清除条目", "clear entry"],
  "C": ["c", "清除", "clear"], "%": ["%", "百分比", "percent"],
  "MC": ["mc", "清除所有记忆", "clear memory"], "MR": ["mr", "记忆调用", "memory recall"],
  "M+": ["m+", "记忆加法", "memory add"], "M-": ["m-", "记忆减法", "memory subtract"],
};

export function findSomButtonMark(marks, press) {
  const aliases = (SOM_ALIASES[press] ?? [String(press).toLowerCase()]).map((a) => a.toLowerCase());
  const hits = (marks ?? []).filter((m) => {
    const b = m.bbox;
    if (b && (b[2] < 20 || b[3] < 18)) return false;
    const lbl = String(m.label ?? m.name ?? "").trim().toLowerCase();
    return lbl && aliases.includes(lbl);
  });
  if (!hits.length) return null;
  hits.sort((a, b) => ((a.bbox?.[2] ?? 999) * (a.bbox?.[3] ?? 999)) - ((b.bbox?.[2] ?? 999) * (b.bbox?.[3] ?? 999)));
  return hits[0];
}

// Parse the CalculatorResults display line from an `ax` text dump (read-only display readback).
export function displayFromAxText(axText) {
  const lines = String(axText ?? "").split(/\r?\n/);
  const line = lines.find((l) => /ID:\s*CalculatorResults\b/i.test(l))
    ?? lines.find((l) => /text\s+(显示为|Display is)/i.test(l));
  if (!line) return null;
  const m = line.match(/(?:text|edit)\s+(.+?),\s*(?:ID:|Description:|Value:|Secondary)/i) ?? line.match(/text\s+(.+?)$/i);
  return m ? parseResultLabel(m[1]) : null;
}

// Legacy helpers retained for older callers/tests.
export function markCenter(mark) {
  if (!mark) return null;
  if (Array.isArray(mark.center)) return { x: mark.center[0], y: mark.center[1] };
  const b = mark.bbox;
  if (Array.isArray(b) && b.length === 4) return { x: b[0] + b[2] / 2, y: b[1] + b[3] / 2 };
  return null;
}
