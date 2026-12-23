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

// src/pr-panel/threads.ts
var exports_threads = {};
__export(exports_threads, {
  STARTED_SKEW_MS: () => STARTED_SKEW_MS,
  othersReplied: () => othersReplied,
  threadWaitsForViewer: () => threadWaitsForViewer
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
var othersReplied = (viewer, now, shown) => {
  const known = new Set(shown.comments.map((comment) => comment.id));
  const last = Math.max(...now.comments.map((comment, index) => known.has(comment.id) ? index : -1));
  return now.comments.slice(last + 1).some((comment) => comment.author !== viewer);
};
