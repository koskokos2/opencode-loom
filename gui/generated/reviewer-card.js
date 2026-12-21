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

// src/pr-panel/reviewer-card.ts
var exports_reviewer_card = {};
__export(exports_reviewer_card, {
  reviewerMark: () => reviewerMark,
  reviewerNotes: () => reviewerNotes,
  reviewerStatus: () => reviewerStatus
});
module.exports = __toCommonJS(exports_reviewer_card);
function reviewerStatus(reviewer) {
  if (reviewer.codeOwner && reviewer.state === "pending") {
    const reason = reviewer.codeOwnerReason;
    if (reason?.kind === "commented")
      return { key: "pr.reviewer.codeOwnerCommented", vars: { login: reason.by } };
    if (reason?.kind === "dismissed")
      return { key: "pr.reviewer.codeOwnerAgain" };
    if (reason?.kind === "draft")
      return { key: "pr.reviewer.codeOwnerDraft" };
    if (reason?.kind === "needed")
      return { key: "pr.reviewer.codeOwnerNeeded" };
    return { key: reviewer.team ? "pr.reviewer.teamCodeOwner" : "pr.reviewer.codeOwner" };
  }
  if (reviewer.team && reviewer.state === "pending")
    return { key: "pr.reviewer.teamPending" };
  return { key: `pr.reviewer.${reviewer.state}`, ...reviewer.at ? { at: reviewer.at } : {} };
}
function reviewerNotes(reviewer) {
  return [
    ...reviewer.uncounted ? [{ key: reviewer.state === "changes" ? "pr.reviewer.uncountedChanges" : "pr.reviewer.uncountedApproval" }] : [],
    ...reviewer.rerequested ? [{ key: "pr.reviewer.rerequested" }] : [],
    ...reviewer.codeOwner && (reviewer.state === "commented" || reviewer.state === "dismissed") ? [{ key: "pr.reviewer.codeOwnerNeeded" }] : [],
    ...reviewer.ownedFiles ? [{ key: "pr.reviewer.ownedFiles", count: reviewer.ownedFiles }] : []
  ];
}
function reviewerMark(reviewer) {
  if (reviewer.codeOwner && reviewer.state !== "approved" && reviewer.state !== "changes")
    return "code-owner";
  return reviewer.state === "pending" && reviewer.dismissed ? "dismissed" : reviewer.state;
}
