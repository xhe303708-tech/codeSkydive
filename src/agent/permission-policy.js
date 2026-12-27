// Operation confirmation policy (docs/windows-overhaul-plan.md §1, §4, §6.3): the three-tier menu
// stored in `<stateDir>/execution-permission.json`. Readers tolerate missing/malformed files and
// fall back to the default `ask-risky`; the file is re-read on every call but cached by mtimeMs so
// an edit written by the C# UI within one turn applies without a restart.
import { readFileSync, renameSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { platform } from "../platform/index.js";

export const MODES = ["always-ask", "ask-risky", "allow-all"];
const DEFAULT_MODE = "ask-risky";

// Path of the execution-permission file. `stateDir` is injected by tests; otherwise the platform
// state dir.
export function permissionFilePath({ stateDir } = {}) {
  return join(stateDir ?? platform.stateDir(), "execution-permission.json");
}

const modeCache = new Map(); // file -> { mtimeMs, mode }

function readMode(file) {
  let st;
  try { st = statSync(file); } catch { return DEFAULT_MODE; }
  const hit = modeCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.mode;
  let doc;
  try { doc = JSON.parse(readFileSync(file, "utf8")); } catch {
    modeCache.set(file, { mtimeMs: st.mtimeMs, mode: DEFAULT_MODE });
    return DEFAULT_MODE;
  }
  const mode = MODES.includes(doc && doc.mode) ? doc.mode : DEFAULT_MODE;
  modeCache.set(file, { mtimeMs: st.mtimeMs, mode });
  return mode;
}

// Current confirmation mode, one of `MODES`. Invalid/missing file -> `ask-risky`.
export function getPermissionMode({ stateDir } = {}) {
  try { return readMode(permissionFilePath({ stateDir })); } catch { return DEFAULT_MODE; }
}

// Validate and persist the mode atomically (`<file>.tmp.<pid>` then rename). Throws an Error with
// `.status = 400` for an invalid mode so the HTTP layer maps it to a 400.
export function setPermissionMode(mode, { stateDir } = {}) {
  if (!MODES.includes(mode)) {
    const e = new Error(`mode must be one of ${MODES.join(", ")}`);
    e.status = 400;
    e.extra = { valid: MODES };
    throw e;
  }
  const file = permissionFilePath({ stateDir });
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `execution-permission.tmp.${process.pid}`);
  writeFileSync(tmp, `${JSON.stringify({ mode, updatedAt: Date.now() }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  modeCache.delete(file);
  return mode;
}

// Read-only snapshot of the Windows integrity-level toggle (`admin-control.json`, written by the
// C# UI / health checks). Missing or malformed -> disabled/medium defaults; never throws.
export function adminControlState({ stateDir } = {}) {
  const file = join(stateDir ?? platform.stateDir(), "admin-control.json");
  try {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    return {
      enabled: !!doc?.enabled,
      pipe: typeof doc?.pipe === "string" ? doc.pipe : "",
      pid: Number(doc?.pid) || 0,
      healthy: !!doc?.healthy,
      integrity: typeof doc?.integrity === "string" ? doc.integrity : "medium",
    };
  } catch {
    return { enabled: false, pipe: "", pid: 0, healthy: false, integrity: "medium" };
  }
}

// --- Risk classification ----------------------------------------------------

// Protected: never touch in any mode (§1 non-bypassable floor).
const PROTECTED_APPS = /(password|credential|keychain|1password|bitwarden|keepass|dashlane|consent\.exe|logonui|credentialuibroker|lockapp|密码|密碼|鑰匙|钥匙串)/i;
// High-risk app surfaces: terminals, shells, registry/consent UI.
const HIGH_APPS = /(terminal|cmd\.exe|powershell|pwsh|conhost|wsl|bash|mintty|terminal|終端|終端機|命令提示符|regedit|registry|控制台|consent)/i;
// Messaging / mail surfaces (used to scope "send" keywords so an ordinary click is not over-flagged).
const MESSAGING = /(qq|telegram|slack|wechat|微信|weixin|whatsapp|钉钉|dingtalk|feishu|lark|mail|outlook|gmail|imap|smtp|邮箱|郵箱|邮件|郵件|message|chat)/i;
const HIGH_VERBS = /(delete|remove|trash|uninstall|format|partition|registry|purchase|buy|pay|payment|order|checkout|transfer|send|submit|post|email|message|login|sign in|reset password|rm\b|del\b)/i;
const HIGH_ZH = /(删除|移除|卸载|安装|格式化|分区|注册表|购买|付款|支付|下单|转账|汇款|寄出|提交|发送|登录|重置密码|确认转账|清空回收站)/;
const SHELL_TOOLS = /^(terminal|shell|cmd|powershell|pwsh|bash|exec)$/i;
const PROTECTED_TOOLS = /^(fill_password|password|credential)$/i;

const textOf = (action) => [action?.description, action?.label, action?.text, action?.target, action?.app, action?.name, action?.site, action?.field]
  .filter(Boolean).join(" ");

// --- Secret / sensitive-data detection (SOTA §2.1.6) --------------------------

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_\-]{16,}\b/,            // OpenAI-style API key
  /\bAKIA[0-9A-Z]{16}\b/,                   // AWS access key id
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./,  // JWT
  /\b[0-9a-f]{32,}\b/i,                     // long hex token
];
const TYPING_KINDS = /^(type|type_text|type_text|key|press_key|enter|tab)$/i;

// Luhn check for a 13–19 digit payment card number.
function isLuhnCard(digits) {
  const d = String(digits).replace(/\D/g, "");
  if (!/^\d{13,19}$/.test(d)) return false;
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

// A long national-ID style run (18 chars, digit + optional trailing X).
const NATIONAL_ID = /\b\d{17}[\dXx]\b/;

// Does the text look like a secret (API key, token, card, national ID)? Short decimals like
// `12.5` and ordinary Calculator arithmetic never match.
export function looksSecret(text) {
  const s = String(text ?? "");
  if (!s) return false;
  if (SECRET_PATTERNS.some((re) => re.test(s))) return true;
  const digits = s.replace(/[\s-]/g, "");
  if (NATIONAL_ID.test(s)) return true;
  if (/\d{13,19}/.test(digits) && isLuhnCard(digits)) return true;
  return false;
}

// Is this action typing sensitive data into a field (password field, or a secret pattern)?
function sensitiveTyping(action) {
  const tool = action.kind || action.tool || action.action || "";
  if (!TYPING_KINDS.test(String(tool))) return false;
  const target = action.target && typeof action.target === "object" ? action.target : {};
  const passwordField = action.isPassword === true || target.isPassword === true || /password|credential|密码|密碼/.test(String(action.field ?? ""));
  if (passwordField) return "protected";
  if (looksSecret(action.text ?? action.field ?? action.label)) return "high";
  return "";
}

// Deterministic critical-point flags (never trust model self-flag alone).
const CRITICAL_VERBS = /(purchase|buy|pay|payment|order|checkout|subscribe|subscription|renew|send|submit|post|email|message|apply|application|transfer|account|credential|payment|change password|reset password|security|permission|grant|delete|remove|trash|uninstall|format|partition)/i;
const CRITICAL_ZH = /(购买|付款|支付|下单|订阅|续费|寄出|发送|提交|申请|转账|汇款|账号|账户|凭据|密码|安全|权限|删除|移除|卸载|格式化|分区)/;

// True when the action is a critical point: money, communication, credential/account/security
// change, destructive irreversible action, or sensitive data entry.
export function criticalPoint(action = {}) {
  const tool = action.kind || action.tool || action.action || "";
  const text = textOf(action);
  return Boolean(tool === "system_input" || CRITICAL_VERBS.test(text) || CRITICAL_ZH.test(text) || sensitiveTyping(action) || HIGH_VERBS.test(String(tool)));
}

// Classify an action as `"low" | "high" | "protected"`.
// `action` shape: { kind|tool|action, app, description, label, text, target, element, mark, x, y, to, site }.
export function classifyRisk(action = {}) {
  const tool = action.kind || action.tool || action.action || "act";
  const app = String(action.app ?? "");
  const target = action.target && typeof action.target === "object" ? action.target : {};
  const passwordField = action.isPassword === true || target.isPassword === true || /password|credential|密码|密碼/.test(String(action.field ?? ""));

  if (PROTECTED_TOOLS.test(tool) || passwordField || PROTECTED_APPS.test(app) || PROTECTED_APPS.test(textOf(action))) {
    return "protected";
  }
  // System (physical/foreground) input is a high-risk capability of its own: allow-all auto-allows
  // it, ask-risky and always-ask prompt for it, and the protected floor above still wins.
  if (tool === "system_input") return "high";
  if (SHELL_TOOLS.test(tool)) return "high";
  const typing = sensitiveTyping(action);
  if (typing === "high") return "high";

  const highKind = /^(delete|remove|trash|rm|del|uninstall|install|format|partition|registry|purchase|buy|pay|payment|order|checkout|transfer|send|submit|post|email|message|shell|terminal|cmd|powershell|bash|exec|quit_app|close_app|login|signin|reset)$/i;
  const verbHit = HIGH_VERBS.test(textOf(action)) || HIGH_ZH.test(textOf(action));
  const messaging = MESSAGING.test(app) || MESSAGING.test(textOf(action));
  if (highKind.test(tool)) return "high";
  if (verbHit) {
    if (messaging || HIGH_APPS.test(app) || /delete|remove|trash|uninstall|format|partition|registry|purchase|buy|pay|payment|order|checkout|transfer|删除|移除|卸载|格式化|分区|注册表|购买|付款|支付|下单|转账|汇款/i.test(textOf(action))) return "high";
  }
  if (HIGH_APPS.test(app)) return "high";
  if (tool === "quit_app" || tool === "close_app") return "high";
  return "low";
}

// Evaluate an action against the current mode. Returns
// `{ decision: "allow"|"ask"|"deny", risk, reason, category }`.
// `sessionAllowed`: Set of categories already granted for this run (session-scoped approvals).
export function evaluatePermission(action = {}, { mode, sessionAllowed = new Set(), stateDir } = {}) {
  const resolvedMode = mode ?? getPermissionMode({ stateDir });
  const risk = classifyRisk(action);
  const category = `${risk}:${action.kind || action.tool || action.action || "act"}:${action.app || "*"}`;
  const base = { risk, category };
  if (risk === "protected") {
    return { ...base, decision: "deny", reason: "password fields, credential entry and the UAC secure desktop are human-only; codeSkydive cannot touch them." };
  }
  const granted = sessionAllowed && (sessionAllowed.has(category) || (action.scope === "session" && sessionAllowed.has(category)));
  if (resolvedMode === "allow-all") {
    return { ...base, decision: "allow", reason: "allow-all mode: the model may act autonomously." };
  }
  if (granted) return { ...base, decision: "allow", reason: "approved for this session." };
  if (resolvedMode === "always-ask") {
    return { ...base, decision: "ask", reason: "always-ask mode: confirm before any mouse/keyboard action." };
  }
  // ask-risky (default): low-risk actions pass, high-risk ones ask unless already granted.
  if (risk === "low") return { ...base, decision: "allow", reason: "low-risk action." };
  return { ...base, decision: "ask", reason: "high-risk action needs user confirmation." };
}
