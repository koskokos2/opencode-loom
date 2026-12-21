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

// src/git-recovery.ts
var exports_git_recovery = {};
__export(exports_git_recovery, {
  PUSH_COMMAND: () => PUSH_COMMAND,
  commitHookFailed: () => commitHookFailed,
  failureHeadline: () => failureHeadline,
  failureReportText: () => failureReportText,
  plainGitOutput: () => plainGitOutput
});
module.exports = __toCommonJS(exports_git_recovery);
function plainGitOutput(output) {
  return output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}
function failureHeadline(output, max = 160) {
  const lines = plainGitOutput(output).replace(/\r\n/g, `
`).split(`
`).map((line) => line.slice(line.lastIndexOf("\r") + 1).trim()).filter(Boolean);
  const reason = lines.find((line) => /^(fatal|error):/i.test(line))?.replace(/^(fatal|error):\s*/i, "");
  const line = reason ? reason.charAt(0).toUpperCase() + reason.slice(1) : lines.at(-1) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
var PUSH_COMMAND = "git push --progress (with -c push.default=upstream when the branch tracks a differently named branch)";
function commitHookFailed(output) {
  const text = plainGitOutput(output);
  return /\b(?:pre-commit|(?:prepare-)?commit-msg) (?:hook|script) (?:failed|rejected)\b/i.test(text) || /\.{2,}Failed[ \t]*\r?\n[ \t]*- hook id: \S/i.test(text) || /^[ \t]*\S*\/(?:pre-commit|(?:prepare-)?commit-msg):[ \t]/m.test(text);
}
var counts = (state) => {
  const parts = [
    state.ahead !== undefined ? `${state.ahead} ahead` : "",
    state.behind !== undefined ? `${state.behind} behind` : ""
  ].filter(Boolean);
  return parts.length ? ` (${parts.join(", ")})` : "";
};
function failureReportText(report) {
  const lines = [
    `Action: ${report.action}`,
    `Started from: ${report.source}`,
    `When: ${new Date(report.at).toISOString()}`,
    `Folder: ${report.directory}`
  ];
  const state = report.state;
  if (state) {
    lines.push("", "Git state just before, as Loom last read it:");
    lines.push(`- ${state.branch ? `Branch ${state.branch}` : "Detached HEAD"}${state.head ? ` at ${state.head}` : ""}`);
    const upstream = state.upstream ?? state.tracking;
    if (upstream)
      lines.push(`- Upstream ${upstream}${counts(state)}`);
    else if (state.branch)
      lines.push("- No upstream");
    if (state.base)
      lines.push(`- Base ${state.base}${state.baseBehind ? `, ${state.baseBehind} commits behind it` : ""}`);
    if (state.changes !== undefined)
      lines.push(`- Uncommitted changes: ${state.changes === 0 ? "none" : `${state.changes} files${state.unstaged !== undefined ? `, ${state.unstaged} with unstaged changes` : ""}`}`);
  }
  const pr = report.pr;
  if (pr) {
    lines.push("", `Pull request: ${pr.repo}#${pr.number}${pr.title ? ` "${pr.title}"` : ""}`);
    if (pr.branch || pr.base)
      lines.push(`- ${pr.branch ?? "?"} → ${pr.base ?? "?"}`);
    if (pr.headSha)
      lines.push(`- Latest commit on GitHub: ${pr.headSha}`);
    if (pr.url)
      lines.push(`- ${pr.url}`);
  }
  for (const detail of report.details ?? []) {
    const text = detail.text.trim();
    if (!text)
      continue;
    lines.push("", text.includes(`
`) ? `${detail.label}:
${text}` : `${detail.label}: ${text}`);
  }
  if (report.command)
    lines.push("", `Command: ${report.command}`);
  lines.push("", "Output:", plainGitOutput(report.output).trim() || "(none)");
  return lines.join(`
`);
}
