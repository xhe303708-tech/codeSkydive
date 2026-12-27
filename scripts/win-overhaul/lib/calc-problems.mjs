// Calculator problem generation + tolerant display parsing for the Calculator bench. Pure logic,
// no native calls; live driver feeds these presses and compares against the parsed display.
const DIGITS = "0123456789";

// Reject localized/English error strings before parsing a number.
const ERROR_RE = /error|overflow|undef|nan|错误|錯誤|無法|无法|不能除以零|除以零|不能被零|算术|溢出|无效|无效输入/i;

// Normalize Unicode dashes to ASCII minus, strip thousands separators / NBSP / spaces.
export function parseCalcDisplay(str) {
  if (str == null) return null;
  let s = String(str)
    .replace(/[−–—]/g, "-")
    .replace(/[ ,  ]/g, "")
    .trim();
  if (!s || ERROR_RE.test(s)) return null;
  if (/^-?$/.test(s)) return null;
  const v = Number(s); // handles scientific E+12 / e-3 notation
  return Number.isFinite(v) ? v : null;
}

function rnd(seed, i) {
  const x = Math.sin(seed * 9301 + i * 49297) * 233280;
  return x - Math.floor(x);
}
function int(seed, i, min, max) { return min + Math.floor(rnd(seed, i) * (max - min + 1)); }
function dec(seed, i) { return Number((rnd(seed, i) * 100).toFixed(2)); }

function intProblem(seed, i) {
  const a = int(seed, i, 1, 999), b = int(seed, i + 1, 1, 999);
  const ops = ["+", "-", "×", "÷"];
  const op = ops[i % 4];
  const presses = [...String(a), op, ...String(b), "="];
  const expected = op === "+" ? a + b : op === "-" ? a - b : op === "×" ? a * b : a / b;
  return { kind: "int", presses, expected, description: `${a} ${op} ${b}` };
}

function decProblem(seed, i) {
  const a = dec(seed, i), b = dec(seed, i + 1) || 1;
  const op = ["+", "-", "×", "÷"][i % 4];
  const presses = [...String(a), op, ...String(b), "="];
  const expected = op === "+" ? a + b : op === "-" ? a - b : op === "×" ? a * b : a / b;
  return { kind: "decimal", presses, expected, description: `${a} ${op} ${b}` };
}

function chainProblem(seed, i) {
  const ops = ["+", "-", "×"];
  const terms = [int(seed, i, 1, 50)];
  const presses = [...String(terms[0])];
  let expected = terms[0];
  const n = 3 + (i % 3); // 3..5 terms => 6..12 presses
  for (let k = 0; k < n; k++) {
    const op = ops[(i + k) % 3];
    const t = int(seed, i + k + 2, 1, 30);
    presses.push(op, ...String(t));
    expected = op === "+" ? expected + t : op === "-" ? expected - t : expected * t;
  }
  presses.push("=");
  return { kind: "chain", presses, expected, description: `chain ${terms[0]}` };
}

function specialProblem(seed, i) {
  const n = int(seed, i, 2, 40);
  const kinds = ["sqrt", "reciprocal", "square", "sign", "square"];
  const kind = kinds[i % kinds.length];
  if (kind === "sqrt") return { kind, presses: [...String(n), "√"], expected: Math.sqrt(n), description: `√${n}` };
  if (kind === "reciprocal") return { kind, presses: [...String(n), "1/x"], expected: 1 / n, description: `1/${n}` };
  if (kind === "sign") return { kind, presses: [...String(n), "±"], expected: -n, description: `±${n}` };
  return { kind, presses: [...String(n), "x²"], expected: n * n, description: `${n}²` };
}

function correctionProblem(seed, i) {
  const a = int(seed, i, 100, 9999), b = int(seed, i + 1, 1, 99);
  const wrong = String(int(seed, i + 3, 0, 9));
  // Type a, append a wrong trailing digit, Backspace back to a, then + b =.
  const presses = [...String(a), wrong, "Backspace", "+", ...String(b), "="];
  return { kind: "correction", presses, expected: a + b, description: `fix ${a}` };
}

// Memory: reset memory, store a, clear input, add/subtract b, recall -> display a+b (or a-b).
function memoryProblem(seed, i) {
  const a = int(seed, i, 60, 200), b = int(seed, i + 1, 1, 50);
  if (i % 2 === 1) {
    return { kind: "memory", presses: ["MC", ...String(a), "M+", "C", ...String(b), "M-", "MR"], expected: a - b, description: `mem ${a}-${b}` };
  }
  return { kind: "memory", presses: ["MC", ...String(a), "M+", "C", ...String(b), "M+", "MR"], expected: a + b, description: `mem ${a}+${b}` };
}

function largeChain(seed, i) {
  const a = int(seed, i, 1000000, 9999999);
  const b = int(seed, i + 1, 100, 9999);
  const presses = [...String(a), "+", ...String(b), "="];
  return { kind: "large", presses, expected: a + b, description: `large ${a}` };
}

// Mix per spec: 30 int, 20 decimal, 15 chain, 10 special, 10 correction, 10 memory, 5 large.
export function generateProblems(seed = 42) {
  const out = [];
  const push = (n, fn) => { for (let i = 0; i < n; i++) out.push(fn(seed, out.length + i)); };
  push(30, intProblem);
  push(20, decProblem);
  push(15, chainProblem);
  push(10, specialProblem);
  push(10, correctionProblem);
  push(10, memoryProblem);
  push(5, largeChain);
  return out;
}

// Relative tolerance comparison.
export function matchesExpected(display, expected) {
  if (expected == null) return display != null;
  if (display == null) return false;
  if (Math.abs(expected) < 1e-9) return Math.abs(display) < 1e-6;
  return Math.abs(display - expected) / Math.abs(expected) <= 1e-6;
}

export { DIGITS };
