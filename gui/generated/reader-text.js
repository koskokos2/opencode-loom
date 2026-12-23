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

// src/pr-panel/reader-text.ts
var exports_reader_text = {};
__export(exports_reader_text, {
  alertMarker: () => alertMarker,
  badgeOf: () => badgeOf,
  firstLine: () => firstLine,
  formatDuration: () => formatDuration,
  githubRefs: () => githubRefs,
  handles: () => handles,
  parseHunkTail: () => parseHunkTail,
  relative: () => relative,
  splitSuggestions: () => splitSuggestions,
  suggestionTarget: () => suggestionTarget,
  taskMarks: () => taskMarks,
  threadText: () => threadText
});
module.exports = __toCommonJS(exports_reader_text);

// src/github-markdown.ts
var FENCE_OPEN = /^ {0,3}(`{3,}(?!.*`)|~{3,})[ \t]*(\S*)/;
function splitSuggestions(markdown) {
  const parts = [];
  let text = [];
  let suggestion;
  let fence;
  const flush = () => {
    if (text.some((line) => line.trim()))
      parts.push({ kind: "markdown", text: text.join(`
`) });
    text = [];
  };
  for (const raw of markdown.split(`
`)) {
    const line = raw.replace(/\r$/, "");
    const opened = FENCE_OPEN.exec(line);
    if (fence) {
      const closes = opened && !opened[2] && opened[1][0] === fence[0] && opened[1].length >= fence.length;
      if (closes) {
        fence = undefined;
        if (suggestion) {
          parts.push({ kind: "suggestion", lines: suggestion });
          suggestion = undefined;
          continue;
        }
      } else if (suggestion) {
        suggestion.push(line);
        continue;
      }
      text.push(raw);
      continue;
    }
    if (opened) {
      fence = opened[1];
      if (opened[2]?.toLowerCase() === "suggestion") {
        flush();
        suggestion = [];
        continue;
      }
    }
    text.push(raw);
  }
  if (suggestion)
    parts.push({ kind: "suggestion", lines: suggestion });
  flush();
  return parts;
}
var suggestionsOf = (markdown) => splitSuggestions(markdown).flatMap((part) => part.kind === "suggestion" ? [part.lines] : []);
function hunkLines(hunk) {
  const out = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of hunk.split(`
`)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith("\\"))
      continue;
    if (raw.startsWith("+"))
      out.push({ kind: "add", num: newLine++, text: raw.slice(1) });
    else if (raw.startsWith("-"))
      out.push({ kind: "del", num: oldLine++, text: raw.slice(1) });
    else if (raw.startsWith(" ")) {
      oldLine++;
      out.push({ kind: "ctx", num: newLine++, text: raw.slice(1) });
    }
  }
  return out;
}
function hunkRange(hunk, start, end) {
  const lines = hunkLines(hunk).filter((line) => line.kind !== "del" && line.num !== undefined && line.num >= start && line.num <= end);
  if (lines.length !== end - start + 1)
    return;
  return lines.map((line) => line.text.replace(/\r$/, ""));
}
var ALERT_KINDS = ["note", "tip", "important", "warning", "caution"];
var ALERT_MARKER = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i;
function alertMarker(text) {
  const match = ALERT_MARKER.exec(text);
  const kind = match?.[1].toLowerCase();
  const known = ALERT_KINDS.find((alert) => alert === kind);
  return match && known ? { kind: known, length: match[0].length } : undefined;
}
var REF = /(?<![\w/.#-])(?:([A-Za-z0-9][\w.-]*\/[\w.-]+)?#(\d+)\b|@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?:\/([\w-]+))?(?![\w@-])|([0-9a-f]{40}|[0-9a-f]{7,12})(?![\w-]))/g;
function githubRefs(text, repo) {
  const refs = [];
  for (const match of text.matchAll(REF)) {
    const [whole] = match;
    const groups = match.slice(1);
    const [otherRepo, issue, login, team, sha] = groups;
    const start = match.index;
    let url;
    if (issue)
      url = `https://github.com/${otherRepo ?? repo}/issues/${issue}`;
    else if (login) {
      if (team && login.toLowerCase() !== repo.split("/")[0].toLowerCase()) {
        refs.push({
          start,
          end: start + 1 + login.length,
          text: `@${login}`,
          url: `https://github.com/${login}`
        });
        continue;
      }
      url = team ? `https://github.com/orgs/${login}/teams/${team}` : `https://github.com/${login}`;
    } else if (sha && /\d/.test(sha) && /[a-f]/.test(sha))
      url = `https://github.com/${repo}/commit/${sha}`;
    if (url)
      refs.push({ start, end: start + whole.length, text: whole, url });
  }
  return refs;
}
var UNITS = [
  ["year", 365 * 86400000],
  ["month", 30 * 86400000],
  ["week", 7 * 86400000],
  ["day", 86400000],
  ["hour", 3600000],
  ["minute", 60000]
];
// src/pr-panel/thread-text.ts
var HUNK_TAIL_LINES = 3;
var parseHunkTail = (hunk) => hunk ? hunkLines(hunk).slice(-HUNK_TAIL_LINES) : [];
var suggestionTarget = (thread) => {
  if (thread.leftSide || !thread.originalLine)
    return;
  const lines = hunkRange(thread.diffHunk, thread.originalStartLine ?? thread.originalLine, thread.originalLine);
  if (!lines)
    return;
  const current = thread.outdated ? undefined : thread.startLine ?? thread.line;
  const atHead = current !== undefined && thread.line - current + 1 === lines.length;
  return { start: atHead ? current : thread.originalStartLine ?? thread.originalLine, lines, atHead };
};
var suggestionText = (thread, body) => {
  const target = suggestionTarget(thread);
  return suggestionsOf(body).map((lines) => {
    const range = target ? `lines ${target.start}-${target.start + target.lines.length - 1}` : "the commented lines";
    const when = target && !target.atHead ? " as they were when the comment was made" : "";
    const diff = [...(target?.lines ?? []).map((line) => `-${line}`), ...lines.map((line) => `+${line}`)];
    return `This comment is a GitHub suggested change: it replaces ${range} of ${thread.path}${when} with the suggestion block's content. As a diff:
\`\`\`diff
${diff.join(`
`)}
\`\`\``;
  }).join(`

`);
};
var handles = (pr, thread) => [
  `Reply: gh api repos/${pr.repo}/pulls/${pr.number}/comments/${thread.replyTo}/replies -f body='<reply>'`,
  `Resolve: gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "${thread.id}"}) { thread { isResolved } } }'`
].join(`
`);
var threadText = (thread) => [
  `File: ${thread.path}${thread.line ? `:${thread.line}` : ""}${thread.outdated ? " (outdated: the code has changed since)" : ""}`,
  ...thread.comments.flatMap((comment, index) => [
    [`@${comment.author} (${comment.url}):
${comment.body.trim()}`, suggestionText(thread, comment.body)].filter(Boolean).join(`

`),
    ...index === 0 && thread.earlier ? [`(${thread.earlier.count} earlier replies left out here; read them on GitHub if they matter.)`] : []
  ])
].join(`

`);
// src/task-list.ts
var TASK_LINE = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\][ \t]+\S)/;
var FENCE = /^(?:[ \t]*>)*[ \t]{0,3}(`{3,}(?!.*`)|~{3,})/;
function taskMarks(markdown) {
  const marks = [];
  let fence;
  let inComment = false;
  let offset = 0;
  for (const line of markdown.split(`
`)) {
    const start = offset;
    offset += line.length + 1;
    if (inComment) {
      if (line.includes("-->"))
        inComment = false;
      continue;
    }
    const opened = FENCE.exec(line)?.[1];
    if (fence) {
      if (opened && opened[0] === fence[0] && opened.length >= fence.length)
        fence = undefined;
      continue;
    }
    if (opened) {
      fence = opened;
      continue;
    }
    const commentAt = line.indexOf("<!--");
    if (commentAt >= 0 && !line.includes("-->", commentAt + 4))
      inComment = true;
    const task = TASK_LINE.exec(line);
    if (task)
      marks.push(start + task[1].length);
  }
  return marks;
}
// src/test-path.ts
var isLowerTestFile = (name) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) || /_test\.(go|py|rs)$/.test(name) || /^test_.*\.py$/.test(name) || name.endsWith("_spec.rb") || /(?:^|_)(?:test|spec)s?\.(?:java|kt|swift)$/.test(name);
var isTestFile = (name) => /(?:Test|Spec)s?\.(?:java|kt|swift)$/.test(name) || isLowerTestFile(name.toLowerCase());
var isTestPath = (path) => isTestFile(path.split("/").pop() ?? path) || /(^|\/)__tests__\//.test(path.toLowerCase());

// src/pr-panel/file-badges.ts
var TEST_COLOR = "#e37933";
var EXTENSION_BADGES = {
  ts: { label: "TS", color: "#519aba" },
  mts: { label: "TS", color: "#519aba" },
  cts: { label: "TS", color: "#519aba" },
  tsx: { label: "TS", color: "#519aba" },
  js: { label: "JS", color: "#cbcb41" },
  mjs: { label: "JS", color: "#cbcb41" },
  cjs: { label: "JS", color: "#cbcb41" },
  jsx: { label: "JS", color: "#519aba" },
  json: { label: "{}", color: "#cbcb41" },
  jsonc: { label: "{}", color: "#cbcb41" },
  md: { label: "M↓", color: "#519aba" },
  mdx: { label: "M↓", color: "#519aba" },
  html: { label: "<>", color: "#e37933" },
  css: { label: "#", color: "#519aba" },
  scss: { label: "#", color: "#f55385" },
  svg: { label: "SV", color: "#a074c4" },
  yml: { label: "Y", color: "#a074c4" },
  yaml: { label: "Y", color: "#a074c4" },
  toml: { label: "CF", color: "#6d8086" },
  sh: { label: "$", color: "#8dc149" },
  bash: { label: "$", color: "#8dc149" },
  sql: { label: "Q", color: "#f55385" },
  prisma: { label: "PR", color: "#519aba" },
  graphql: { label: "GQ", color: "#f55385" },
  py: { label: "PY", color: "#519aba" },
  go: { label: "GO", color: "#519aba" },
  rs: { label: "RS", color: "#e37933" },
  rb: { label: "RB", color: "#cc3e44" },
  java: { label: "JV", color: "#cc3e44" },
  kt: { label: "KT", color: "#e37933" },
  swift: { label: "SW", color: "#e37933" },
  php: { label: "PH", color: "#a074c4" },
  c: { label: "C", color: "#519aba" },
  h: { label: "H", color: "#a074c4" },
  cpp: { label: "C+", color: "#519aba" },
  cs: { label: "C#", color: "#8dc149" },
  vue: { label: "VU", color: "#8dc149" },
  svelte: { label: "SV", color: "#cc3e44" },
  tf: { label: "TF", color: "#a074c4" },
  proto: { label: "PB", color: "#519aba" },
  dockerfile: { label: "DK", color: "#519aba" },
  lock: { label: "LK", color: "#6d8086" }
};
var badgeOf = (path) => {
  const name = (path.split("/").pop() ?? path).toLowerCase();
  const test = isTestPath(path);
  if (name === "dockerfile" || name.startsWith("dockerfile."))
    return EXTENSION_BADGES.dockerfile;
  if (name === "makefile")
    return { label: "MK", color: "#e37933" };
  if (name.startsWith(".env"))
    return { label: "EN", color: "#cbcb41" };
  const ext = name.includes(".") ? name.split(".").pop() ?? "" : "";
  const base = EXTENSION_BADGES[ext] ?? { label: ext.slice(0, 2).toUpperCase() || "·", color: "#8b949e" };
  return test ? { label: base.label, color: TEST_COLOR } : base;
};
// src/pr-panel/format.ts
var relative = (time, now) => {
  if (!Number.isFinite(time) || time <= 0)
    return "";
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1)
    return "now";
  if (minutes < 60)
    return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
};
var formatDuration = (seconds) => {
  if (seconds === undefined)
    return "";
  if (seconds < 60)
    return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
};
// src/pr-panel/first-line.ts
var firstLine = (body) => (body.replace(/<!--[\s\S]*?-->/g, "").split(`
`).map((line) => line.replace(/<[^>]*>/g, "").replace(/^\s*(?:>+|#+|[-*+]|\d+\.)\s*/, "").replace(/[*_`~]/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").trim()).find((line) => line.length > 0 && !/^\[!\w+\]$/.test(line)) ?? "").slice(0, 200);
