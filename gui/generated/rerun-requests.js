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

// src/pr-panel/rerun-requests.ts
var exports_rerun_requests = {};
__export(exports_rerun_requests, {
  rerunJobs: () => rerunJobs,
  unreportedJobs: () => unreportedJobs,
  withRequestedReruns: () => withRequestedReruns
});
module.exports = __toCommonJS(exports_rerun_requests);
var STATUS_ORDER = { fail: 0, cancelled: 1, pending: 2, pass: 3 };
function rerunJobs(items, what, runs) {
  const picked = typeof what !== "string" ? [what] : items.filter((check) => check.runId !== undefined && runs.includes(check.runId) && (what === "all" || check.status === "fail" || check.status === "cancelled"));
  return picked.flatMap((check) => check.runId !== undefined && check.jobId !== undefined ? [{ name: check.name, runId: check.runId, jobId: check.jobId }] : []);
}
var reported = (items, job) => items.some((check) => check.runId === job.runId && check.name === job.name && check.jobId !== job.jobId);
function unreportedJobs(items, requests) {
  const jobs = new Map(requests.flatMap((request) => request.jobs.map((job) => [job.jobId, job])));
  return [...jobs.values()].filter((job) => !reported(items, job));
}
function withRequestedReruns(items, requests) {
  const waiting = unreportedJobs(items, requests);
  if (!waiting.length)
    return [...items];
  const old = new Set(waiting.map((job) => job.jobId));
  return [
    ...items.filter((check) => check.jobId === undefined || !old.has(check.jobId)),
    ...waiting.map((job) => ({ name: job.name, status: "pending", runId: job.runId }))
  ].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name));
}
