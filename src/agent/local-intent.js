// Deterministic local intent fast path for voice takes that are unmistakably commands.
// An always-on microphone sends every take through the intent gate; when that gate calls a model
// whose first token arrives after the client's 2 s budget, every command pays the full timeout
// and is then accepted by the fallback anyway. Clear imperatives (action verb + object, after
// optional filler and politeness) are therefore accepted here at once, with no model call.
// Anything that is not a clean imperative (talk, statements, negations, questions) returns null
// so the model or the existing fallback decides; when unsure the gate still accepts, never drops.

// Leading interjections/fillers people say before a command ("嗯，打开浏览器", "um, open Notes").
// Only pure filler runs are removed, so a real sentence after them keeps its own words.
const FILLER_PREFIX = /^(?:(?:[嗯唔啊呃额哦噢喔哈呵诶欸哎唉嘿哼]+[\s，,。.!！?？、…~～-]*|(?:um+|uh+|hm+|mm+|ah+|oh+|er+|erm|well|okay|ok)[\s，,。.!！?？、…~～-]+))+/i;

// Polite / request framing that still leaves a command ("请帮我打开…", "can you click…").
const POLITE = /^(?:(?:请|请你?|请帮我|帮我|帮忙|麻烦你?|给我|替我|能不能帮我|能不能|能否|可不可以|可以帮我|可以|你可以|你能|你帮我|please|pls|can you|could you|would you|will you)\s*)*/i;

// Action verbs that begin a direct command. Kept aligned with the apps' own direct-action list
// (app-win HudModel.Voice.cs) plus common voice phrasing ("把窗口最大化" is left to the planner).
const DIRECT = new RegExp(
  "^(?:" +
    "打开|開啟|开启|启动|打開|啟動|开一下|点开|關閉|关闭|关掉|退出|点击一下|点一下|点击|點擊|按下|按一下|输入|輸入|打出来|键入|搜索一下|搜一下|搜索|搜下|查找|查一下|播放|暂停|暫停|继续|繼續|切换|切到|切換|删除|刪除|删掉|下载|下載|安装|安裝|卸载|卸載|运行|運行|执行|執行|截图|截屏|复制|複製|粘贴|貼上|剪切|保存|另存|发送|發送|新建|创建|建立|返回|后退|最大化|最小化|滚动|滾動|往下|往上|往下滚|往下滑|往上滑|访问|訪問|转到|轉到|刷新|回车|回車|全屏" +
    "|open|launch|start|close|click|press|type|write|enter|search|find|play|pause|resume|stop|switch|delete|remove|download|install|uninstall|run|execute|screenshot|capture|copy|paste|cut|save|send|create|new|back|forward|scroll|navigate|go to|visit|refresh|reload|maximize|minimize|select|drag|zoom" +
  ")(?:\\b|\\s|$|[\\u3400-\\u9fff])",
  "i"
);

/** Strip leading filler interjections; the rest of the take is unchanged. */
export function stripLeadFiller(text) {
  return String(text ?? "").trim().replace(FILLER_PREFIX, "").trim();
}

/**
 * The verdict for a clear imperative take, or null when it is not one.
 * Returns { instruction: true, reason: "direct command", by: "fastpath" } (no rewrite: the
 * take is already in the user's words, so returning it unchanged is the safe rewrite).
 */
export function localDirectIntent(text) {
  const original = String(text ?? "").trim();
  if (!original || original.length > 120) return null;
  const body = stripLeadFiller(original);
  if (!body || body.length > 120) return null;
  const rest = body.replace(POLITE, "") || body;
  if (!DIRECT.test(rest)) return null;
  // A trailing question mark after an imperative can still be a request ("能帮我打开吗"); keep it.
  return { instruction: true, reason: "direct command", by: "fastpath" };
}
