// Deterministic local fast path for simple "open the browser and open <site>" voice takes. These used to pay
// two or more remote planner turns (and could sit behind a 60 s 504) even though the action is one open_app
// with a URL. Only complete, unambiguous takes qualify; anything with a further task stays with the planner.
import { randomUUID } from "node:crypto";
import { withContext } from "./thread.js";
import { stripLeadFiller } from "./local-intent.js";
import { isBrowser, openWeb, searchUrl, webTarget } from "./weblink.js";
import { approachEvent, clickEvent, localVisualTarget } from "./local-visual.js";

const MODES = ["continue", "new", "same"];
const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

const BROWSER_WORD = String.raw`(浏览器|瀏覽器|browser|(?:microsoft\s+)?edge|msedge|chrome|谷歌(?:浏览器|瀏覽器)?|google\s+chrome|firefox|火狐(?:浏览器|瀏覽器)?)`;
const LEAD = new RegExp(String.raw`^(?:打开|開啟|开启|启动|啟動|open|launch|start)\s*(?:一下)?\s*(?:the\s+)?(${BROWSER_WORD})(?=$|[\s,，。;；:：、]|然后|并且|并|再|接着|打开|访问|進入|进入|搜索|搜一下|search|visit|go\s+to|navigate|and\b)`, "i");
const USING = new RegExp(String.raw`^(?:用|在|使用|with|using|in)\s*(?:the\s+)?(${BROWSER_WORD})\s*(?:里|中|上)?\s*`, "i");
const CONNECT = /^(?:[\s，,。.;；:：、~～…-]+|然后|并且|并|再|接着|而且|and\s+then\b|and\b|then\b)/i;
const NAV = /^(?:(?:打开|開啟|访问|訪問|进入|進入|去看看|看看)|(?:open|visit|go\s+to|navigate\s+to|browse(?:\s+to)?)\b|上\s*|搜索|搜一下|搜下|查找|查一下|百度一下|(?:search(?:\s+for)?|google)\b)\s*/i;
const POLITE = /^(?:(?:请|请你?|请帮我|帮我|帮忙|麻烦你?|给我|替我|能不能帮我|能不能|能否|可不可以|可以帮我|可以|你可以|你能|你帮我|please|pls|can\s+you|could\s+you|would\s+you|will\s+you)[\s，,]*)+/i;
const PURE_TAIL = /[，,。;；!！?？\n]|然后|并且|接着|再|点击|点一下|输入|下载|注册|登录|填写|选择|回车|播放/;

const SITES = [
  [["4399", "四三九九"], "https://www.4399.com/", "4399"],
  [["bilibili", "哔哩哔哩", "哔哩", "b站"], "https://www.bilibili.com/", "哔哩哔哩"],
  [["baidu", "百度"], "https://www.baidu.com/", "百度"],
  [["taobao", "淘宝"], "https://www.taobao.com/", "淘宝"],
  [["tmall", "天猫"], "https://www.tmall.com/", "天猫"],
  [["jd", "京东"], "https://www.jd.com/", "京东"],
  [["zhihu", "知乎"], "https://www.zhihu.com/", "知乎"],
  [["weibo", "微博"], "https://weibo.com/", "微博"],
  [["douyin", "抖音"], "https://www.douyin.com/", "抖音"],
  [["iqiyi", "爱奇艺"], "https://www.iqiyi.com/", "爱奇艺"],
  [["youku", "优酷"], "https://www.youku.com/", "优酷"],
  [["bing", "必应"], "https://www.bing.com/", "必应"],
  [["github"], "https://github.com/", "GitHub"],
  [["pinduoduo", "拼多多"], "https://www.pinduoduo.com/", "拼多多"],
  [["xiaohongshu", "小红书"], "https://www.xiaohongshu.com/", "小红书"],
  [["163", "网易"], "https://www.163.com/", "网易"],
  [["qq", "腾讯"], "https://www.qq.com/", "腾讯"],
  [["sina", "新浪"], "https://www.sina.com.cn/", "新浪"],
];
const ALIASES = new Map();
for (const [keys, url, label] of SITES) for (const key of keys) ALIASES.set(key.toLowerCase(), { url, label });
const SITE_TAIL = /\s*(?:小游戏|网站|網站|官网|官網|首页|首頁|网页|網頁|页面|頁面|网|網)$/i;

function browserFor(word, os, early = null) {
  const s = String(word || "").toLowerCase();
  if (/edge|msedge/.test(s)) return os === "darwin" ? "Microsoft Edge" : "msedge";
  if (/chrome|谷歌/.test(s)) return os === "darwin" ? "Google Chrome" : "chrome";
  if (/firefox|火狐/.test(s)) return os === "darwin" ? "Firefox" : "firefox";
  if (isBrowser(early)) return early;
  return os === "darwin" ? "Safari" : "msedge";
}

function siteFor(target) {
  let t = target.replace(/\s+/g, "").trim();
  for (let i = 0; i < 3 && SITE_TAIL.test(t); i++) t = t.replace(SITE_TAIL, "");
  return ALIASES.get(t.toLowerCase()) ?? null;
}

/**
 * Plan a complete "open browser + open site/search" take, else null. `options`: { os, early } where
 * early is an app already opened while the user was speaking (used for the browser when the take said
 * "browser"). Only URL/domain targets, known site aliases and explicit search queries qualify.
 */
export function fastWebPlan(text, { os = process.platform, early = null } = {}) {
  const raw = String(text ?? "").trim();
  let t = stripLeadFiller(raw).replace(POLITE, "").trim();
  if (!t || t.length > 140) return null;
  let m = LEAD.exec(t) ?? USING.exec(t);
  if (!m) return null;
  const browserWord = m[1];
  let rest = t.slice(m[0].length).trim();
  for (let guard = 0; guard < 8; guard++) {
    const c = CONNECT.exec(rest);
    if (!c) break;
    rest = rest.slice(c[0].length).trimStart();
  }
  const nav = NAV.exec(rest);
  if (!nav) return null;
  const searchMode = /搜索|搜一下|搜下|查找|查一下|百度一下|search|google/i.test(nav[0]);
  rest = rest.slice(nav[0].length).trim();
  rest = rest.replace(/^(?:一下|the\s+site\s+|the\s+page\s+|网站|網站|网页|網頁|页面|頁面)\s*/i, "").trim();
  let target = rest.replace(/^[“"']+|[”"']+$/g, "").replace(/[。.!！?？]+$/, "").trim();
  if (!target || target.length > 80 || PURE_TAIL.test(target)) return null;
  const app = browserFor(browserWord, os, early);
  const appLabel = /浏览器|瀏覽器|browser/i.test(browserWord) ? (HAN.test(raw) ? "浏览器" : "the browser") : browserWord;
  if (searchMode) {
    const query = target.replace(SITE_TAIL, "").trim() || target;
    const url = searchUrl(app, query);
    const tgt = webTarget(app, { search: query });
    if (!tgt || tgt.error) return null;
    return { app, appLabel, target: tgt, label: query, search: true };
  }
  const hostLike = /^(?:https?:\/\/)?(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:[/?#][^\s]*)?$/i.test(target);
  if (hostLike) {
    const tgt = webTarget(app, { url: target });
    if (!tgt || tgt.error) return null;
    return { app, appLabel, target: tgt, label: tgt.host.replace(/^www\./i, ""), search: false };
  }
  const site = siteFor(target);
  if (!site) return null;
  const tgt = webTarget(app, { url: site.url });
  if (!tgt || tgt.error) return null;
  return { app, appLabel, target: tgt, label: site.label, search: false };
}

export function webDoneText(instruction, plan) {
  const zh = HAN.test(String(instruction ?? "")) && !KANA.test(String(instruction ?? ""));
  if (plan.search) return zh ? `已在浏览器中搜索 ${plan.label}。` : `Searched for ${plan.label} in the browser.`;
  return zh ? `已打开浏览器并打开 ${plan.label}。` : `Opened ${plan.label} in the browser.`;
}

/** Existing-style run: no model, one local openWeb call with tool/status events. */
export function fastWebRun(runs, instruction, plan, context, threadMode = "continue", opener = null) {
  const id = randomUUID(), t0 = Date.now();
  const zh = HAN.test(String(instruction ?? "")) && !KANA.test(String(instruction ?? ""));
  let thread = null;
  try {
    thread = runs.threads.pick(MODES.includes(threadMode) ? threadMode : "continue");
    thread.activate?.();
    thread.busy = true;
    thread.lastActive = Date.now();
    thread.push({ role: "user", content: withContext(instruction, context) }, { kind: "instruction", run: id });
  } catch { thread = null; }
  let resolveClosed;
  const closed = new Promise((resolve) => { resolveClosed = resolve; });
  const run = { id, instruction, threadId: thread?.id ?? null, said: [instruction], provider: undefined, fastWeb: true, pendingSteer: null, stopped: false, result: null, closed };
  run.stop = () => { run.stopped = true; };
  run.steer = (text, ctx) => { run.pendingSteer = { text, context: ctx }; };
  run.release = () => { thread = null; };
  runs.runs.set(id, run);
  runs.evictOverflowRuns?.();
  runs.active = run;
  const emit = (ev) => runs.publish({ ...ev, run_id: id, t: Date.now() });
  let finished = false;
  const complete = (text, ok, state) => {
    if (finished) return;
    finished = true;
    run.result = { ok, text, state, turns: 0, tool_calls: 1, ms: Date.now() - t0 };
    try { thread?.push({ role: "assistant", content: text }, { kind: "answer", run: id }); thread && (thread.busy = false, thread.lastActive = Date.now()); } catch { /* best effort */ }
    try { runs.memory?.remember?.(run); } catch { /* best effort */ }
    try { thread?.save?.(thread); } catch { /* best effort */ }
    emit({ type: "final", ok, text, turns: 0, tool_calls: 1, ms: run.result.ms, thread_id: run.threadId, ...(ok ? {} : { code: "web_failed" }) });
    emit({ type: "status", state });
    runs.rt.log?.(`agent fastweb ${plan.app} ${plan.target.url} for "${String(instruction).slice(0, 40)}" ok=${ok} in ${run.result.ms} ms`);
    run.release();
    resolveClosed(run.result);
    if (run.pendingSteer && !run.stopped) { const p = run.pendingSteer; run.pendingSteer = null; setTimeout(() => runs.start(p.text, { context: p.context, thread: "same" }), 0); }
  };
  // Published after the HTTP reply, like switchRun, so a HUD subscribing just after POST sees the start.
  setTimeout(async () => {
    if (run.stopped) { complete(zh ? "已停止。" : "Stopped.", false, "stopped"); return; }
    emit({ type: "status", state: "planning" });
    emit({ type: "tool", name: "open_app", args: { app: plan.app, ...(plan.search ? { search: plan.label } : { url: plan.target.url }) }, state: "started" });
    emit({ type: "status", state: "acting", message: "open_app" });
    // Move the virtual cursor toward the browser window while the URL/page is opening; after the page is
    // confirmed, the click step lands there and produces the ripple. No physical mouse input is sent.
    let target = await localVisualTarget(runs, plan.app);
    let approached = false;
    if (run.stopped) { complete(zh ? "已停止。" : "Stopped.", false, "stopped"); return; }
    if (target) { emit(approachEvent(plan.app, plan.label, target.point, "local-web", target)); approached = true; }
    else emit({ type: "step", app: plan.app, action: "open", label: plan.label, agent: "codeSkydive", agent_id: "local-web" });
    let out;
    const open = opener ?? runs.openWeb ?? openWeb;
    try {
      out = await runs.rt.run(() => open(plan.app, plan.target, { x: runs.rt.engine?.x }), { reset: false, exclusive: true, label: `codeSkydive open_app ${plan.app} ${plan.target.url}` });
    } catch (e) { out = `error: ${e.message}`; }
    const ok = !run.stopped && typeof out === "string" && out.startsWith("ok: ");
    emit({ type: "tool", name: "open_app", state: ok ? "done" : "failed", ms: Date.now() - t0, note: String(out ?? "").slice(0, 300) });
    if (run.stopped) { complete(zh ? "已停止。" : "Stopped.", false, "stopped"); return; }
    if (ok)
    {
        const latest = await localVisualTarget(runs, plan.app);
        if (latest) target = latest;
        if (target) {
            if (!approached) emit(approachEvent(plan.app, plan.label, target.point, "local-web", target));
            emit(clickEvent(plan.app, plan.label, target.point, "local-web", target));
        } else if (approached) {
            emit({ type: "step", app: plan.app, action: "open", label: plan.label, agent: "codeSkydive", agent_id: "local-web" });
        }
    }
    const text = ok ? webDoneText(instruction, plan) : (zh ? `浏览器已打开，但还没有确认 ${plan.label} 页面加载成功。` : `The browser is open, but I could not confirm that ${plan.label} loaded.`);
    complete(text, ok, ok ? "done" : "error");
  }, 0);
  return run;
}
