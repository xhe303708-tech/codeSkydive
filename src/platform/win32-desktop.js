// Windows desktop shortcuts by the name a person says ("完美世界竞技平台", "微信"). The desktop is
// the user's folder and the public folder; the list is read at most once a minute. A lookup returns
// the shortcut entry (name, label, app and full path) or null, and never guesses between two apps.
import { readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const EXT = /\.(lnk|url|exe|appref-ms)$/i;
const TTL_MS = 60_000;
const TRAILING_KIND = /\s*(?:桌面)?(?:快捷方式|图标)$/;
const NOISE = /[\s·•_\-—–.,，。!?！？'"“”‘’()（）[\]【】]/g;
const norm = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(EXT, "").replace(TRAILING_KIND, "").replace(NOISE, "");

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

function choose(entries, query) {
  const q = norm(query);
  if (!q) return null;
  const rows = entries.map((entry) => ({ entry, name: norm(entry.name) })).filter((row) => row.name);
  const exact = rows.filter((row) => row.name === q);
  if (exact.length === 1) return exact[0].entry;
  if (exact.length > 1 || q.length < 2) return null;
  const prefix = rows.filter((row) => row.name.startsWith(q) || q.startsWith(row.name));
  if (prefix.length === 1) return prefix[0].entry;
  const contains = rows.filter((row) => row.name.includes(q) || q.includes(row.name));
  if (contains.length === 1) return contains[0].entry;
  if (q.length < 3) return null;
  const fuzzy = rows.map((row) => ({ entry: row.entry, score: 1 - distance(q, row.name) / Math.max(q.length, row.name.length) }))
    .filter((row) => row.score >= 0.72)
    .sort((a, b) => b.score - a.score);
  if (!fuzzy.length) return null;
  if (fuzzy.length === 1 || fuzzy[0].score - fuzzy[1].score >= 0.08) return fuzzy[0].entry;
  return null;
}

function desktopDirs({ dirs, env, home }) {
  if (dirs) return dirs;
  const roots = [env.USERPROFILE || home, env.PUBLIC, env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter(Boolean);
  return [...new Set(roots.map((root) => join(root, "Desktop")))];
}

function shortcutTarget(file, runSync = execFileSync) {
  if (/\.exe$/i.test(file)) return file;
  if (!/\.lnk$/i.test(file) || process.platform !== "win32") return null;
  try {
    const ps = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${file.replaceAll("'", "''")}')
$s.TargetPath`;
    const out = runSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
      { timeout: 5000, windowsHide: true }).toString("utf8").replace(/^\uFEFF/, "").trim();
    return out || null;
  } catch { return null; }
}

/** A lookup `name -> desktop shortcut descriptor | null`; `dirs` and `now` are for tests. */
export function windowsDesktopApps({ dirs, env = process.env, home = homedir(), now = Date.now, resolveTarget = shortcutTarget } = {}) {
  let entries = null, at = 0;
  const targets = new Map();
  const read = () => {
    const found = [], seen = new Set();
    for (const dir of desktopDirs({ dirs, env, home })) {
      let files = [];
      try { files = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const file of files.filter((f) => (f.isFile() || f.isSymbolicLink()) && EXT.test(f.name)).sort((a, b) => a.name.localeCompare(b.name))) {
        const name = file.name.replace(EXT, "");
        const key = norm(name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        found.push({ name, label: name, app: name, path: join(dir, file.name), desktop: true });
      }
    }
    return found;
  };
  return (query) => {
    if (!entries || now() - at > TTL_MS) { entries = read(); at = now(); targets.clear(); }
    const hit = choose(entries, query);
    if (!hit) return null;
    if (!targets.has(hit.path)) targets.set(hit.path, resolveTarget(hit.path));
    const target = targets.get(hit.path);
    // A shortcut's file name need not be its process name ("微信" opens WeChat.exe). Keep the spoken
    // label, but use the target image for the native helper's window lookup when one is available.
    const exe = /\.exe$/i.test(target ?? "") ? basename(target).replace(/\.exe$/i, "") : null;
    return { ...hit, ...(target && { target }), ...(exe && { app: exe }) };
  };
}
