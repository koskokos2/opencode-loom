var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __moduleCache = /* @__PURE__ */ new WeakMap;
var __toCommonJS = (from) => {
  var entry = __moduleCache.get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function")
    __getOwnPropNames(from).map((key) => !__hasOwnProp.call(entry, key) && __defProp(entry, key, {
      get: () => from[key],
      enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
    }));
  __moduleCache.set(from, entry);
  return entry;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: (newValue) => all[name] = () => newValue
    });
};

// src/pr-panel/reviewer-card.ts
var exports_reviewer_card = {};
__export(exports_reviewer_card, {
  reviewerStatus: () => reviewerStatus,
  reviewerNotes: () => reviewerNotes,
  reviewerMark: () => reviewerMark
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
