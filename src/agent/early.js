// Early voice actions: an "open <app>" or "click the <app> icon on my desktop" at the head of a voice take
// starts while the user is still speaking. The apps post every partial text of a take (POST /agent/early);
// when its lead clause names an app this computer has ("打开相册，删除重复的照片", "点击我桌面上的完美世界竞技平台",
// "open Notes and ..."), the app is opened at once, in the background as open_app does, before the rest of the
// sentence is heard, checked or planned. The run that follows is told it is open (withContext), and the intent
// check passes a take whose lead is the action already taken, with no model call. A take that changes its mind
// ("打开相册，不对，打开备忘录", or a later partial that no longer opens that app) undoes the action: an app this
// opened is quit again, one that was already running is left alone, and the new target is opened instead.
// A take discarded or left out undoes it too.
import { openApp } from "./tools.js";
import { darwinApps } from "./early-apps.js";
import { windowsDesktopApps } from "../platform/win32-desktop.js";
import { desktopIcon } from "../platform/win32-desktop-icon.js";
import { stripLeadFiller } from "./local-intent.js";
import { cursorAvailable, cursorId, waitCursor } from "./cursor-gate.js";

const POLITE = String.raw`(?:(?:我?\s*(?:现在|目前)?\s*)?(?:请你?|帮我|帮忙|麻烦你?|给我|替我|我需要你|我要你|我想让你|想让你|需要你|能不能帮我|能不能|能否|可不可以|可以帮我|你可以|你能|你帮我|please|can you|could you|would you|will you)\s*)*`;
const POLITE_RE = new RegExp(`^${POLITE}`, "i");
const OPEN_VERB = new RegExp(String.raw`^(?:打开|开启|启动|打開|開啟|啟動|(?:please\s+)?(?:open|launch|start)(?:\s+up)?)\s*(?:一下)?\s*(?:the\s+)?`, "i");
const CLICK_VERB = /^(?:点击一下|点一下|点开|点下|单击|双击|点击|點一下|點開|點擊|(?:double[- ]?)?click(?:\s+on)?|tap)\s*(?:一下)?\s*(?:the\s+)?/i;
const PRE_DESKTOP = /^(?:(?:在)?\s*(?:(?:我|我的|你|电脑|这台电脑)(?:的)?\s*)?(?:桌面|desktop)\s*(?:上面|上|里|中)?\s*(?:的)?|on\s+(?:my\s+|the\s+)?desktop\s*,?\s*)/i;
const POST_DESKTOP = /^(?:(?:(?:我|我的|你|电脑|这台电脑)?(?:的)?\s*)?(?:桌面|desktop)\s*(?:上面|上|里|中|的|应用图标|软件图标|图标|快捷方式)\s*(?:的)?\s*(?:(?:应用)?图标|快捷方式)?|on\s+(?:my\s+|the\s+)?desktop\s*,?\s*|desktop\s+(?:icon|shortcut)\s+)/i;
// A location word in front of (or after) a shortcut's own name: "点击页面的 X", "屏幕上的 X",
// "X on the page". Accepted only when the rest is exactly a desktop shortcut, so a real page
// control ("点击页面上的保存按钮") never becomes an app launch.
const LOCATIVE_HEAD = /^(?:(?:页面|屏幕|桌面|主屏幕|电脑|desktop|screen|page)\s*(?:上面|上|里面|里|中间|中)?\s*(?:的)?\s*)+/i;
const LOCATIVE_TAIL = /\s*(?:(?:icon|shortcut)\s+)?(?:(?:on|in)\s+(?:the\s+)?(?:page|screen|desktop)|(?:页面|屏幕|桌面)(?:上面|上|里面|里|中间|中)?(?:的)?)\s*$/i;
// Words that take back what came before them in the same take.
const RETRACT = /不对|算了|说错了|搞错了|不要了|不用了|\b(?:no wait|wait no|scratch that|never mind|cancel that)\b/i;
const STOP = /[，,。.;；！!？?、\n]|然后|再|并且|并|\b(?:and|then)\b/i;
const TAIL = /\s*(?:(?:的)?(?:桌面)?(?:应用|软件|程序)?(?:图标|快捷方式)|图标|快捷方式|app|应用|软件|程序|一下|吧|呀|啊)$/i;
const RECENT_MS = 60_000;
// After a pure-open command's app name only politeness/punctuation may follow ("打开浏览器吧",
// "open Notes please"). Any other words mean there is a further task for the planner.
const PURE_TAIL = /^(?:[\s，,。.;；！!？?、~～…-]|一下|吧|呀|啊|呗|哦|嘛|谢谢|好吗|行吗|可以吗|app|应用|软件|程序|图标|快捷方式|please|thanks|thank you|now)*$/i;

// Chinese and spoken names of common apps per platform; other names must match an installed app exactly.
const ALIASES = {
  darwin: {
    相册: "Photos", 照片: "Photos", 图片: "Photos", 备忘录: "Notes", 笔记: "Notes", 计算器: "Calculator", 日历: "Calendar",
    提醒事项: "Reminders", 提醒: "Reminders", 邮件: "Mail", 地图: "Maps", 音乐: "Music", 访达: "Finder", 终端: "Terminal",
    系统设置: "System Settings", 设置: "System Settings", 浏览器: "Safari", 微信: "WeChat", 文本编辑: "TextEdit", 预览: "Preview",
    通讯录: "Contacts", 信息: "Messages", 短信: "Messages", 天气: "Weather", 时钟: "Clock", 剪映: "VideoFusion-macOS",
  },
  win32: {
    相册: "Photos", 照片: "Photos", 图片: "Photos", 记事本: "Notepad", 计算器: "Calculator", 画图: "mspaint", 日历: "Calendar",
    邮件: "Mail", 地图: "Maps", 浏览器: "msedge", 文件资源管理器: "explorer", 资源管理器: "explorer", 设置: "ms-settings:",
    微信: "WeChat", 终端: "Terminal", 剪映: "JianyingPro",
  },
};
const ENGLISH = { darwin: ["Photos", "Notes", "Calculator", "Calendar", "Reminders", "Mail", "Maps", "Music", "Finder", "Terminal", "Safari", "WeChat", "TextEdit", "Preview", "Contacts", "Messages"],
  win32: ["Photos", "Notepad", "Calculator", "Paint", "Calendar", "Mail", "Maps", "Edge", "Terminal", "WeChat", "Explorer"] };
const CJK = /^[\u3400-\u9fff]/;

/** The part of a take after its last retraction ("打开相册，不对，打开备忘录" -> "打开备忘录"). */
export function lastIntent(text) {
  const parts = String(text ?? "").split(RETRACT);
  return parts.at(-1).replace(/^[\s，,。.;；！!？?、]+/, "");
}

function cleanName(raw) {
  let s = String(raw).trim().replace(/\s+(?:please|thanks|thank you|now)\s*$/i, "");
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.replace(/\s+(?:icon\s+)?(?:on\s+(?:my\s+|the\s+)?desktop|desktop\s+(?:icon|shortcut))\s*$/i, "");
    s = s.replace(TAIL, "").trim();
    if (s === before) break;
  }
  return s;
}

const sameName = (a, b) => String(a ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "")
  === String(b ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");

// The desktop shortcut a click phrase names after its location word ("页面的雷神加速器").
function desktopNamed(found, name) {
  if (!found?.desktop) return false;
  const label = found.said ?? found.label ?? found.name;
  const head = String(name).replace(LOCATIVE_HEAD, "").trim();
  const tail = head.replace(LOCATIVE_TAIL, "").trim();
  return (head !== name && sameName(label, head)) || (tail !== head && sameName(label, tail));
}

// installed() may return the app name alone (macOS, tests) or a desktop entry with the shortcut path.
function installedHit(found, name) {
  if (!found) return null;
  if (typeof found === "string") return { app: found, said: name };
  const app = found.app ?? found.name ?? found.label ?? found.path;
  if (!app) return null;
  return { app, said: found.label ?? found.name ?? name, ...(found.path && { launchPath: found.path }), ...(found.desktop && { desktop: true }) };
}

// The lead clause names an app to open (or a desktop shortcut to click), and the text after its name.
function parseLead(text, os = process.platform, installed = () => null) {
  let t = stripLeadFiller(lastIntent(text).trim()).replace(POLITE_RE, "").trimStart();
  let desktop = false;
  const pre = PRE_DESKTOP.exec(t);
  if (pre) {
    const after = t.slice(pre[0].length);
    if (OPEN_VERB.test(after) || CLICK_VERB.test(after)) { t = after; desktop = true; }
  }
  const open = OPEN_VERB.exec(t);
  const click = open ? null : CLICK_VERB.exec(t);
  const m = open || click;
  if (!m) return null;
  let rest = t.slice(m[0].length).trimStart();
  const onDesktop = POST_DESKTOP.exec(rest);
  if (onDesktop) { rest = rest.slice(onDesktop[0].length).trimStart(); desktop = true; }
  // "click Notepad" may mean a control inside the current page; only an explicit desktop target may
  // start a launch from a click verb. An "open ..." command keeps its older, broader app resolution.
  if (!desktop && (/\s+(?:icon\s+)?(?:on\s+(?:my\s+|the\s+)?desktop|desktop\s+(?:icon|shortcut))\s*$/i.test(rest)
    || /桌面(?:图标|快捷方式)\s*$/i.test(rest))) desktop = true;
  const aliases = ALIASES[os] ?? {};
  // Chinese names may run straight into the next words in a partial without punctuation ("打开相册删除").
  if (CJK.test(rest)) {
    const hit = Object.keys(aliases).filter((k) => rest.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    if (hit && (!click || desktop)) return { app: aliases[hit], said: hit, rest: rest.slice(hit.length), ...(desktop && { desktop: true }) };
    const raw = rest.split(STOP)[0].trim();
    const name = cleanName(raw);
    if (!name || name.length > 40) return null;
    const found = installedHit(installed(name), name);
    const desktopHit = found?.desktop && (sameName(found.said, name) || desktopNamed(found, name));
    const allowed = found && (!click || desktop || desktopHit);
    return allowed ? { ...found, rest: rest.slice(raw.length), ...((desktop || desktopHit) && { desktop: true }) } : null;
  }
  const raw = rest.split(STOP)[0];
  const name = cleanName(raw);
  if (!name || name.length > 40) return null;
  const english = (ENGLISH[os] ?? []).find((n) => n.toLowerCase() === name.toLowerCase());
  if (english && (!click || desktop)) {
    return { app: os === "win32" && english === "Edge" ? "msedge" : os === "win32" && english === "Paint" ? "mspaint" : english, said: name,
      rest: rest.slice(raw.length), ...(desktop && { desktop: true }) };
  }
  const found = installedHit(installed(name), name);
  const desktopHit = found?.desktop && (sameName(found.said, name) || desktopNamed(found, name));
  const allowed = found && (!click || desktop || desktopHit);
  return allowed ? { ...found, rest: rest.slice(raw.length), ...((desktop || desktopHit) && { desktop: true }) } : null;
}

/** The app named by the take's lead clause, or null. `installed(name)` answers for names outside the table. */
export function leadApp(text, os = process.platform, installed = () => null) {
  return parseLead(text, os, installed);
}

/**
 * The app named by a pure "open <app>" take, or null when more is asked (a URL, search, a
 * second task, "open Notes and write…"). Leading filler is ignored as in leadApp.
 */
export function openOnlyApp(text, os = process.platform, installed = () => null) {
  const lead = parseLead(text, os, installed);
  if (!lead) return null;
  return PURE_TAIL.test(lead.rest.trim()) ? lead : null;
}

export class EarlyActions {
  /** `rt`: the runtime (run, engine, log); `os`, `installed`, `launch` and `now` for tests. */
  constructor(rt, { os = process.platform, installed = os === "darwin" ? darwinApps() : os === "win32" ? windowsDesktopApps() : () => null, launch = openApp, icon = desktopIcon, now = Date.now } = {}) {
    Object.assign(this, { rt, os, installed, launch, icon, now });
    this.takes = new Map(); // take id -> { app, launched, at, opening }
  }

  /** A partial or final text of take `take`. Resolves { app } when an action is (or already was) taken, else null. */
  async heard(take, text) {
    const key = String(take ?? "");
    if (!key) return null;
    const lead = leadApp(text, this.os, this.installed);
    const had = this.takes.get(key);
    if (had && had.app === lead?.app) return { app: had.app };
    if (had && !lead && !RETRACT.test(text)) return { app: had.app }; // a partial still forming
    if (had) await this.undo(key, `the take now says "${String(text).slice(0, 60)}"`);
    if (!lead) return null;
    const action = this.begin(text, lead, key);
    await action.opening;
    return action.failed ? null : { app: action.app };
  }

  /**
   * Starts the lead action outside the live-voice endpoint (a typed command, or a take whose early
   * endpoint never saw the full phrase). With no take key the action is not kept for a later claim:
   * the fast run that asked for it owns the result.
   */
  begin(text, lead = leadApp(text, this.os, this.installed), take = null) {
    if (!lead) return null;
    const action = { app: lead.app, said: lead.said, launched: false, at: this.now(), text: String(text),
      ...(lead.launchPath && { launchPath: lead.launchPath }), ...(lead.desktop && { desktop: true }) };
    if (take != null) { this.takes.set(String(take), action); this.keep(); }
    action.opening = this.open(action);
    return action;
  }

  async open(action) {
    const x = this.rt.engine?.x;
    const t0 = this.now();
    try {
      action.launched = !(await this.running(action.app));
      // A desktop shortcut opens by clicking its desktop icon. Point the HUD's DSH animator at the icon
      // and let it reach the target before the shell starts the shortcut; the actual launch stays local.
      const icon = action.launchPath ? await this.icon(action.said || action.app).catch(() => null) : null;
      if (icon) {
        action.icon = icon;
        const gate = cursorAvailable() ? cursorId() : null;
        this.rt.onStep?.({
          type: "step", app: action.said || action.app, action: "click",
          point: [icon.x, icon.y], x: icon.x, y: icon.y, window: icon.window,
          window_frame: icon.frame, label: action.said || action.app, agent: "voice", agent_id: "desktop-open",
          ...(gate && { cursor_id: gate }),
        });
        if (gate) {
          const started = Date.now();
          const reached = await waitCursor(gate);
          this.rt.log?.(`voice early: desktop icon pointer ${reached ? "reached" : "timed out"} at ${icon.x},${icon.y} in ${Date.now() - started} ms`);
        }
      }
      await this.rt.run(async () => {
        await this.launch(action.launchPath ?? action.app);
        // Windows starts a background app on its first read; a desktop shortcut is launched by the shell.
        if (!action.launchPath) await x?.ax?.(action.app).catch(() => {});
      }, { reset: false, app: action.app, label: `codeSkydive early open_app ${action.app}` });
      // The window probe can take up to 1.5 s and only refines the cursor target; never hold the launch for it.
      if (action.launchPath) void this.waitVisible(action.app).then(async (visible) => {
        action.visible = visible;
        if (visible) await x?.ax?.(action.app).catch(() => {});
      });
      this.rt.onStep?.({ type: "step", app: action.app, action: "open", point: null, label: action.app, agent: "voice" });
      this.rt.log?.(`voice early: opened ${action.launchPath ?? action.app}${action.launched ? "" : " (already running)"} in ${this.now() - t0} ms from "${action.text.slice(0, 40)}"`);
    } catch (e) {
      action.failed = true;
      this.rt.log?.(`voice early: open ${action.app} failed: ${e.message}`);
    }
  }

  async running(app) {
    const x = this.rt.engine?.x;
    try {
      const r = await x?.client?.call?.("pid", { app: (await x.names?.resolve?.(app)) ?? app }, { timeoutMs: 2000 });
      return (r?.pid ?? 0) > 0;
    } catch { return false; }
  }

  // A desktop shortcut is launched directly, so never ask the helper's resolving reads to launch its target
  // a second time. Poll the non-launching resolve op for the window the clicked shortcut opened.
  async waitVisible(app, timeoutMs = 1500) {
    const client = this.rt.engine?.x?.client;
    if (typeof client?.call !== "function") return false;
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try {
        const r = await client.call("resolve", { app }, { timeoutMs: 800, launch: false });
        if (r?.window) return true;
      } catch { /* the shortcut may still be starting */ }
      await new Promise((ok) => setTimeout(ok, 150));
    }
    return false;
  }

  /** Takes back the action of `take`: quits the app if this opened it. */
  async undo(take, why) {
    const a = this.takes.get(String(take ?? ""));
    if (!a) return;
    this.takes.delete(String(take));
    await a.opening;
    if (a.failed || !a.launched) { this.rt.log?.(`voice early: kept ${a.app} (${why}; it was already running)`); return; }
    try {
      await this.rt.run(() => this.rt.engine.plan({ app: a.app, steps: [{ quit: true }], state: "none" }), { reset: false, app: a.app, label: `codeSkydive early undo ${a.app}` });
      this.rt.log?.(`voice early: quit ${a.app} again (${why})`);
    } catch (e) { this.rt.log?.(`voice early: undo ${a.app} failed: ${e.message}`); }
  }

  /** The recent action whose app the words `text` still open, or null; `claim` marks it used by a run. */
  matching(text, { claim = false } = {}) {
    const lead = leadApp(text, this.os, this.installed);
    if (!lead) return null;
    for (const [key, a] of this.takes) {
      if (a.app !== lead.app || a.failed || this.now() - a.at > RECENT_MS) continue;
      if (claim) this.takes.delete(key);
      return a;
    }
    return null;
  }

  /** `context` for a run of `text`, with `early` naming the app already opened for it (the action is claimed). */
  into(text, context) {
    const a = this.matching(text, { claim: true });
    if (!a) return context;
    return { ...(context && typeof context === "object" ? context : {}), early: a.app,
      ...(a.desktop && { earlyDesktop: true, earlyVisible: !!a.visible }),
      ...(a.icon && { earlyIcon: a.icon }) };
  }

  keep() {
    for (const [key, a] of this.takes) if (this.now() - a.at > RECENT_MS) this.takes.delete(key);
  }
}
