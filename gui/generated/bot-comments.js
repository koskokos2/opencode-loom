var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};

// src/pr-panel/bot-comments.ts
var exports_bot_comments = {};
__export(exports_bot_comments, {
  FOLD_MIN_HIDDEN_CHARS: () => FOLD_MIN_HIDDEN_CHARS,
  botPreview: () => botPreview,
  collapseClosedDetails: () => collapseClosedDetails,
  isLongBotComment: () => isLongBotComment,
  openAllDetails: () => openAllDetails,
  stripHtmlComments: () => stripHtmlComments,
  textLineCount: () => textLineCount,
  visibleText: () => visibleText,
  warningKind: () => warningKind
});
module.exports = __toCommonJS(exports_bot_comments);
var BOT_CLAMP_CHARS = 220;
var BOT_CLAMP_LINES = 4;
var isLongBotComment = (body) => body.length > BOT_CLAMP_CHARS || body.split(`
`).length > BOT_CLAMP_LINES;
var ALERT_BLOCK = /^\s*>\s*\[!(WARNING|CAUTION|IMPORTANT)\]/im;
var WARNING_EMOJI = /⚠|🚨|❌|⛔|🔴/u;
var BOT_WARNING_WORDS = /\b(fail(ed|ure|ing|s)?|vulnerab\w*|security|breaking|critical|high severity|leak(s|ed|ing)?|exposed|secret)\b/i;
var warningKind = (body, isBot) => ALERT_BLOCK.test(body) || WARNING_EMOJI.test(body) ? "alert" : isBot && BOT_WARNING_WORDS.test(botFirstLine(body)) ? "keyword" : undefined;
var collapseClosedDetails = (text) => {
  let previous;
  do {
    previous = text;
    text = text.replace(/<details(?![^>]*\bopen\b)[^>]*>((?:(?!<details\b)[\s\S])*?)<\/details>/gi, (_, inner) => {
      const summary = /<summary[^>]*>([\s\S]*?)<\/summary>/i.exec(inner)?.[1].trim();
      return summary ? `
${summary}
` : `
`;
    });
  } while (text !== previous);
  return text;
};
var botFirstLine = (body) => collapseClosedDetails(body.replace(/<!--[\s\S]*?-->/g, "")).split(`
`).find((line) => line.trim() && !/^\s*<\/?(details|summary|div|p|br|img|picture|source|hr|table|tr|td)\b/i.test(line))?.trim() ?? "";
var botPreview = (body) => {
  const lines = body.replace(/<!--[\s\S]*?-->/g, "").split(`
`);
  const first = botFirstLine(body);
  const alerts = [];
  for (let i = 0;i < lines.length; i++) {
    if (!/^\s*>\s*\[!(WARNING|CAUTION|IMPORTANT|NOTE|TIP)\]/i.test(lines[i]))
      continue;
    const block = [lines[i]];
    while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]))
      block.push(lines[++i]);
    alerts.push(block.join(`
`));
  }
  return [first, ...alerts].filter(Boolean).join(`

`);
};
var visibleText = (markdown) => markdown.replace(/<!--[\s\S]*?-->/g, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "").replace(/[#>*_`|~-]/g, "").replace(/\s+/g, " ").trim();
var FOLD_MIN_HIDDEN_CHARS = 80;
var stripHtmlComments = (markdown) => markdown.replace(/<!--[\s\S]*?-->/g, "");
var openAllDetails = (markdown) => markdown.replace(/<details\b(?![^>]*\bopen\b)/gi, "<details open");
var textLineCount = (markdown) => stripHtmlComments(markdown).split(`
`).filter((line) => visibleText(line)).length;
