// Plain-text cleanup for spoken TTS: replies arrive as markdown (headings, lists, code fences, links,
// emphasis) which a synthesizer would read out aloud. These rules strip the markup and leave words a
// voice can say; punctuation stays where it helps the prosody.
const CODE_FENCE = /```[\s\S]*?```/g;
const INLINE_CODE = /`([^`]*)`/g;
const LINK = /\[([^\]]*)\]\([^)]*\)/g;
const IMAGE = /!\[[^\]]*\]\([^)]*\)/g;
const EMPHASIS = /(\*\*|__|\*|_)(?=\S)([\s\S]*?\S)\1/g;
const BULLET = /^\s*[-*+•]\s+/gm;
const HEADING = /^\s{0,3}#{1,6}\s*/gm;
const TABLE_SEP = /^\s*\|?[\s:-]+\|[\s:|-]*$/gm;
const HTML_TAG = /<[^>]+>/g;

/** Hard cap on the text one synthesis turn speaks (spec 6.4). */
export const MAX_SPEECH_CHARS = 600;

/**
 * Turns a reply into clean plain text for the voice engine. Long output is capped at
 * <see cref="MAX_SPEECH_CHARS"/> characters; mechanical click logs and URLs are removed.
 */
export function cleanSpeechText(input) {
  if (input == null) return "";
  let text = String(input);
  text = text.replace(IMAGE, "");
  text = text.replace(CODE_FENCE, " ");
  text = text.replace(INLINE_CODE, "$1");
  text = text.replace(LINK, "$1");
  text = text.replace(HTML_TAG, " ");
  text = text.replace(EMPHASIS, "$2");
  text = text.replace(BULLET, "");
  text = text.replace(HEADING, "");
  text = text.replace(TABLE_SEP, " ");
  // Bare URLs are read letter by letter by most engines; the reply's own words carry the meaning.
  text = text.replace(/https?:\/\/\S+/g, "");
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/\s*\n\s*/g, "。");
  text = text.replace(/[。。；;]+/g, "。");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > MAX_SPEECH_CHARS) text = text.slice(0, MAX_SPEECH_CHARS).trimEnd();
  return text;
}
