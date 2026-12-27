// Main pre-merge verification gates for the Windows overhaul.
//
// Run from the repo root:
//   node scripts/win-overhaul/main-verify-gates.mjs [--json <outPath>]
//
// Pure Node stdlib (no external npm deps). Checks:
//   1. The 32 protected files still match their pre-overhaul SHA-256 manifest.
//   2. Every modified or untracked source file ends in an allowed source suffix and is <= 300 lines.
//   3. HEAD still matches the overhaul baseline (warning only, not a hard failure).
//   4. Whether Inno Setup (ISCC.exe) is available on this host.
//
// Exit code is 1 only for a protected-hash mismatch/missing file or a source file over 300 lines.
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const LINE_LIMIT = 300;
const SOURCE_SUFFIXES = new Set([".js", ".mjs", ".cjs", ".rs", ".cs", ".py", ".ps1"]);
const EXCLUDED_DIRS = ["bin", "obj", "target", "node_modules", ".git"];
const BASELINE_REF = "ee11d52";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(here, "..", "..");

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : null;
}
const jsonOut = argValue("--json");

function git(args) {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    return "";
  }
}

function sha256File(relPath) {
  const abs = join(repoRoot, relPath);
  if (!existsSync(abs) || !statSync(abs).isFile()) return null;
  const h = createHash("sha256");
  h.update(readFileSync(abs));
  return h.digest("hex");
}

// --- 1. Protected files -----------------------------------------------------

function protectedManifestPath() {
  const fallback = join(
    process.env.LOCALAPPDATA || "",
    "codeSkydive", "backups", "pre-overhaul-20261225-042756", "protected-hashes-before.json"
  );
  return process.env.CODESKYDIVE_PROTECTED_MANIFEST || fallback;
}

function readExpectedHash(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return value.sha256 || value.sha256Hex || null;
  return null;
}

function checkProtected() {
  const manifestPath = protectedManifestPath();
  const result = { manifest: manifestPath, checked: 0, matched: 0, mismatched: [], missing: [] };
  let raw;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    result.error = `cannot read manifest: ${err.message}`;
    return result;
  }
  for (const [file, value] of Object.entries(raw)) {
    const expected = (readExpectedHash(value) || "").toLowerCase();
    const actual = sha256File(file);
    result.checked += 1;
    if (actual === null) {
      result.missing.push(file);
      continue;
    }
    if (actual.toLowerCase() === expected) {
      result.matched += 1;
    } else {
      result.mismatched.push({ file, expected, actual });
    }
  }
  return result;
}

// --- 2. Modified / untracked source files -----------------------------------

function splitPorcelainZ(text) {
  // git status --porcelain=v1 -z: NUL-separated records; rename/copy records carry
  // two paths back to back: status, old path, NUL, new path.
  const records = text.split("\u0000").filter((x) => x.length > 0);
  const out = [];
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const status = rec.slice(0, 2);
    const firstPath = rec.slice(3);
    if (/^[RC]/.test(status)) {
      const secondPath = records[i + 1];
      out.push({ status, paths: [firstPath, secondPath] });
      i += 1;
    } else {
      out.push({ status, paths: [firstPath] });
    }
  }
  return out;
}

function isExcluded(relPath) {
  const parts = relPath.split(/[\\/]/);
  return parts.some((p) => EXCLUDED_DIRS.includes(p));
}

function lineCount(abs) {
  const content = readFileSync(abs, "utf8");
  if (content === "") return 0;
  const lines = content.split(/\r?\n/);
  return content.endsWith("\n") ? lines.length - 1 : lines.length;
}

function checkSourceFiles() {
  const status = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const records = splitPorcelainZ(status);
  const scanned = [];
  for (const rec of records) {
    for (const rel of rec.paths) {
      if (!rel || isExcluded(rel)) continue;
      const ext = "." + rel.split(".").pop();
      if (!SOURCE_SUFFIXES.has(ext)) continue;
      const abs = join(repoRoot, rel);
      if (!existsSync(abs) || !statSync(abs).isFile()) continue;
      scanned.push({ file: rel, lines: lineCount(abs) });
    }
  }
  const violations = scanned.filter((f) => f.lines > LINE_LIMIT).sort((a, b) => b.lines - a.lines);
  const nearLimit = scanned
    .filter((f) => f.lines <= LINE_LIMIT)
    .sort((a, b) => b.lines - a.lines)
    .slice(0, 20);
  return { scanned: scanned.length, violations, nearLimit, maxLines: scanned.reduce((m, f) => Math.max(m, f.lines), 0) };
}

// --- 3. Baseline HEAD -------------------------------------------------------

function checkBaseline() {
  const head = git(["rev-parse", "HEAD"]).trim();
  const baseline = git(["rev-parse", BASELINE_REF]).trim();
  return { head, baseline, headMatchesBaseline: Boolean(head) && head === baseline };
}

// --- 4. Inno Setup ----------------------------------------------------------

function findIscc() {
  if (process.env.CODESKYDIVE_ISCC && existsSync(process.env.CODESKYDIVE_ISCC)) return process.env.CODESKYDIVE_ISCC;
  const p86 = process.env["ProgramFiles(x86)"] || "";
  const candidates = [
    join(process.env.LOCALAPPDATA || "", "Programs", "Inno Setup 7", "ISCC.exe"),
    join(process.env.LOCALAPPDATA || "", "Programs", "Inno Setup 6", "ISCC.exe"),
    join(process.env.ProgramFiles || "", "Inno Setup 7", "ISCC.exe"),
    join(process.env.ProgramFiles || "", "Inno Setup 6", "ISCC.exe"),
    join(p86, "Inno Setup 7", "ISCC.exe"),
    join(p86, "Inno Setup 6", "ISCC.exe"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

// --- Report -----------------------------------------------------------------

const protectedResult = checkProtected();
const sourceResult = checkSourceFiles();
const baselineResult = checkBaseline();
const iscc = findIscc();

const failures = [];
if (protectedResult.mismatched.length > 0) failures.push(`protected files mismatched: ${protectedResult.mismatched.length}`);
if (protectedResult.missing.length > 0) failures.push(`protected files missing: ${protectedResult.missing.length}`);
if (sourceResult.violations.length > 0) failures.push(`source files over ${LINE_LIMIT} lines: ${sourceResult.violations.length}`);

const report = {
  repoRoot,
  protected: protectedResult,
  sourceFiles: sourceResult,
  baseline: baselineResult,
  innoSetupAvailable: Boolean(iscc),
  innoSetupPath: iscc,
  lineLimit: LINE_LIMIT,
  failures,
  ok: failures.length === 0,
};

if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify(report, null, 2));
} else {
  console.log(JSON.stringify(report, null, 2));
}
process.exit(report.ok ? 0 : 1);
