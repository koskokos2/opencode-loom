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

// src/prompts.ts
var exports_prompts = {};
__export(exports_prompts, {
  DEFAULT_COMMIT_INSTRUCTIONS: () => DEFAULT_COMMIT_INSTRUCTIONS,
  EDITABLE_PROMPTS: () => EDITABLE_PROMPTS,
  fillPrompt: () => fillPrompt
});
module.exports = __toCommonJS(exports_prompts);
var DEFAULT_COMMIT_INSTRUCTIONS = [
  "Write a git commit message for the changes below.",
  "- Match the style of the recent commit subjects, if any are listed.",
  "- Write one subject line in the imperative mood, under 72 characters.",
  "- Add a short body only if the diff shows a reason for the change that the subject can't carry. Don't guess at reasons the diff doesn't show.",
  "- Your reply becomes the commit message as is, so reply with the message alone: no quotes, code fences or commentary, and no Co-authored-by or AI attribution lines."
].join(`
`);
var EDITABLE_PROMPTS = [
  { key: "changes.explainPrompt", group: "changes", vars: [] },
  { key: "changes.commitDraftPrompt", group: "changes", vars: [] },
  { key: "text.polishPrompt", group: "changes", vars: [] },
  { key: "pr.askPrompt", group: "pr", vars: [] },
  { key: "pr.fixPrompt", group: "pr", vars: ["branch"] },
  { key: "pr.fixCiPrompt", group: "pr", vars: ["count", "branch"] },
  { key: "pr.updateBasePrompt", group: "pr", vars: ["branch", "base"] },
  { key: "fix.actionPrompt", group: "git", vars: ["action"] },
  { key: "fix.stashedPrompt", group: "git", vars: ["action", "stash"] },
  { key: "fix.reapplyPrompt", group: "git", vars: ["action", "stash"] },
  { key: "git.maintenancePrompt", group: "git", vars: ["repo"] }
];
var fillPrompt = (template, vars = {}) => template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name) => (name in vars) ? String(vars[name]) : match);
