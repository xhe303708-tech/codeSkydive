// The language of the user's words: Chinese is answered in Chinese whatever the UI language,
// Traditional when the words are written in Traditional characters, English when they have Latin
// letters, else the app's language. The final event carries {lang} so the apps word their own cards.
const LANGS = new Set(["zh-Hans", "zh-Hant", "en"]);
const TRAD = /[開關這為們說話請幫裡後點時麼個來對發會還應該經過圖書寫訊號網頁圖檔錄視聽讀變體與從見計].*/;

export const hasCJK = (s) => /[\u3400-\u9fff]/.test(String(s ?? ""));

/** The language of a run's words; `fallback` (the app's) only for words with no letters. */
export function speechLang(text, fallback = "en") {
  const s = String(text ?? "");
  if (hasCJK(s)) return TRAD.test(s) ? "zh-Hant" : "zh-Hans";
  if (/[A-Za-z]/.test(s)) return "en";
  return LANGS.has(fallback) ? fallback : "en";
}

/** {lang} of a run's words for its final event: the apps write the result card in it, so a Chinese
 *  instruction gets an all-Chinese card whatever the interface language. null without letters. */
export const wordsLang = (words) => (/[A-Za-z\u3400-\u9fff]/.test(String(words ?? "")) ? { lang: speechLang(words) } : null);
