// Privacy guard (contract v2 section 6.6). The guard fails closed: when a focused control is a
// password field, the foreground app is a password manager, or the window title names a sign-in /
// credential prompt, the cloud request is blocked. Uncertainty errs toward blocking rather than
// leaking screen content.
//
// It also escapes untrusted screen text before it enters a local model prompt, so raw on-screen
// strings cannot inject prompt structure.

// Known password managers / credential brokers (substring match, case-insensitive).
const PASSWORD_MANAGERS = [
  "1password", "bitwarden", "keepass", "keepassxc", "lastpass", "enpass",
  "windowssecurityaccountbroker", "credential", "authenticator",
];

// Window-title phrases that name a sign-in / credential prompt, EN then ZH. Bare "密码" alone does
// NOT block a document like "密码学讲义.pdf"; only actual credential phrases do.
const CREDENTIAL_PATTERNS = [
  /sign in with password/i, /\bpassword\s+(required|protected|to unlock)\b/i, /enter (your )?password/i,
  /输入密码/, /密码登录/, /登录密码/, /登录验证/, /密码验证/, /确认密码/, /修改密码/, /解锁屏幕/,
  /輸入密碼/, /密碼登入/, /登入密碼/,
];

function passwordFlag(node) {
  if (!node) return false;
  return Boolean(node.isPassword ?? node.IsPassword ?? node.is_password ?? node.properties?.isPassword);
}

/** Does the process name identify a password manager or credential broker? */
export function isPasswordManager(processName) {
  const p = String(processName ?? "").toLowerCase();
  return PASSWORD_MANAGERS.some((m) => p.includes(m));
}

/** Does the title match a credential / sign-in prompt phrase? */
export function looksCredentialPrompt(title) {
  const t = String(title ?? "");
  return CREDENTIAL_PATTERNS.some((re) => re.test(t));
}

/**
 * Decide whether the current foreground context may be sent to the cloud.
 * @param {object} o
 * @param {{isPassword?:boolean,role?:string,label?:string}} [o.uiaFocused]  also accepts `focus`.
 * @param {string} [o.windowTitle]
 * @param {string} [o.processName]
 * @returns {{blocked:boolean, reason:string, sensitiveWindows:Array<{title:string,processName:string}>}}
 */
export function inspectPrivacy(o = {}) {
  const { uiaFocused = o.focus ?? null, windowTitle = "", processName = "" } = o;
  const sensitiveWindows = [];
  const reasons = [];

  if (passwordFlag(uiaFocused)) {
    reasons.push("focused control is a password field");
    sensitiveWindows.push({ title: windowTitle, processName });
  }
  if (isPasswordManager(processName)) {
    reasons.push("foreground app is a password manager or credential broker");
    sensitiveWindows.push({ title: windowTitle, processName });
  }
  if (looksCredentialPrompt(windowTitle)) {
    reasons.push("window title names a sign-in / credential prompt");
    sensitiveWindows.push({ title: windowTitle, processName });
  }

  return {
    blocked: reasons.length > 0,
    reason: reasons.join("; ") || "ok",
    sensitiveWindows: sensitiveWindows.filter((w) => w.title || w.processName),
  };
}

const UNSAFE = /[<>&\x00-\x1f]/g;

/**
 * Wrap untrusted screen text for a local model prompt: control characters and angle brackets are
 * neutralized, then the whole fragment is tagged as untrusted screen text.
 */
export function escapeUntrusted(text) {
  const clean = String(text ?? "")
    .replace(UNSAFE, (ch) => (ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === "&" ? "&amp;" : " "));
  return `<untrusted_screen_text>${clean}</untrusted_screen_text>`;
}
