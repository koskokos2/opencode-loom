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

// src/pr-panel/threads.ts
var exports_threads = {};
__export(exports_threads, {
  threadWaitsForViewer: () => threadWaitsForViewer,
  STARTED_SKEW_MS: () => STARTED_SKEW_MS
});
module.exports = __toCommonJS(exports_threads);

// src/review-threads.ts
var waitingForViewer = (thread, viewerIsAuthor) => {
  const answered = thread.comments.map((comment) => comment.byViewer && !comment.pending);
  const last = answered.at(-1);
  if (thread.resolved || last === undefined || last)
    return false;
  return viewerIsAuthor || answered.includes(true);
};

// src/pr-panel/threads.ts
var STARTED_SKEW_MS = 60000;
var threadWaitsForViewer = (pr, thread) => !!pr.viewer && waitingForViewer({
  resolved: thread.resolved,
  comments: thread.comments.map((comment) => ({
    byViewer: comment.author === pr.viewer,
    pending: comment.pending
  }))
}, pr.viewerIsAuthor);
