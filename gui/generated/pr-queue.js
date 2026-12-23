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

// src/pr-queue.ts
var exports_pr_queue = {};
__export(exports_pr_queue, {
  CHECKS_START_MS: () => CHECKS_START_MS,
  asBranchPr: () => asBranchPr,
  checksState: () => checksState,
  checksWait: () => checksWait,
  clusterByTicket: () => clusterByTicket,
  continueSnooze: () => continueSnooze,
  matchesQueue: () => matchesQueue,
  noticeVersion: () => noticeVersion,
  prKey: () => prKey,
  prQueue: () => prQueue,
  readiness: () => readiness
});
module.exports = __toCommonJS(exports_pr_queue);
var prKey = (pr) => `${pr.repo.toLowerCase()}#${pr.number}`;
function readiness(pr, unread = false) {
  if (pr.state !== "open")
    return;
  if (pr.review === "CHANGES_REQUESTED" || pr.checks === "FAILURE" || pr.checks === "ERROR")
    return "attention";
  if (pr.mergeState === "DIRTY")
    return "attention";
  if ((pr.waiting ?? 0) > 0 || !pr.byOthers && unread)
    return "unresolved";
  if (pr.checks === "PENDING" || pr.checks === "EXPECTED")
    return "running";
  const reviewed = pr.review !== "REVIEW_REQUIRED";
  if (pr.mergeState === "BEHIND" || pr.mergeState === "BLOCKED" && reviewed)
    return "waiting";
  if (pr.moreThreads)
    return;
  if ((pr.mergeState === "CLEAN" || pr.mergeState === "HAS_HOOKS") && reviewed)
    return "ready";
  return;
}
var HEAD = 0;
var MERGE = 4;
var COMMENTED = 5;
var UPDATED = 6;
var REQUESTED = 7;
var detailsLoaded = (pr) => !!(pr.headSha || pr.review || pr.checks) || pr.mergeState !== undefined;
function noticeVersion(pr, updated, requested, loaded = detailsLoaded(pr)) {
  const none = loaded ? "NONE" : null;
  return JSON.stringify([
    pr.headSha || null,
    pr.checks || none,
    pr.review || none,
    pr.waiting ?? null,
    pr.mergeState === "UNKNOWN" ? null : pr.mergeState || null,
    pr.othersCommentedAt || (pr.headSha ? 0 : null),
    updated || null,
    requested ?? null
  ]);
}
function versionParts(version) {
  try {
    const parts = JSON.parse(version);
    return Array.isArray(parts) ? parts : undefined;
  } catch {
    return;
  }
}
var known = (value) => value !== null && value !== undefined && value !== "";
var isOlder = (before, after) => typeof before === "number" && typeof after === "number" && after < before;
function readBefore(before, after) {
  return isOlder(before[UPDATED], after[UPDATED]) && !known(after[HEAD]);
}
function continueSnooze(saved, now) {
  if (saved === now)
    return saved;
  const before = versionParts(saved);
  const after = versionParts(now);
  if (!before || before.length !== after?.length)
    return;
  if (readBefore(before, after))
    return saved;
  if (known(before[HEAD]) && !known(before[COMMENTED]))
    before[COMMENTED] = 0;
  const oldList = isOlder(before[UPDATED], after[UPDATED]);
  const next = [];
  for (const [i, part] of before.entries()) {
    const current = after[i];
    if (!known(part))
      next.push(current);
    else if (!known(current) || part === current || (i === COMMENTED || i === UPDATED) && isOlder(part, current) || i === MERGE && current === "BEHIND" && part !== "DIRTY" || i === REQUESTED && oldList)
      next.push(part);
    else
      return;
  }
  return JSON.stringify(next);
}
function checksState(pr, loaded = detailsLoaded(pr)) {
  if (!pr.checks)
    return loaded ? "none" : undefined;
  return pr.checks === "PENDING" || pr.checks === "EXPECTED" ? "running" : "finished";
}
var CHECKS_START_MS = 2 * 60000;
function checksWait() {
  const quiet = new Map;
  return {
    over(key, saved, now, checks, time) {
      const before = versionParts(saved);
      const after = versionParts(now);
      if (!checks || before && after && readBefore(before, after))
        return false;
      if (checks !== "none") {
        quiet.delete(key);
        return checks === "finished";
      }
      const since = quiet.get(key) ?? time;
      quiet.set(key, since);
      return time - since >= CHECKS_START_MS;
    },
    next: (time) => Math.min(Infinity, ...[...quiet.values()].map((since) => since + CHECKS_START_MS).filter((at) => at > time))
  };
}
var asBranchPr = (pr) => ({
  repo: pr.repo,
  branch: pr.branch,
  base: pr.base ?? "",
  number: pr.number,
  title: pr.title,
  url: pr.url,
  state: pr.draft ? "draft" : "open",
  review: pr.review,
  checks: pr.checks,
  mergeState: pr.mergeState,
  waiting: pr.waiting,
  moreThreads: pr.moreThreads
});
function prQueue(lists, activity, tickets) {
  const rows = new Map;
  const add = (pr, source) => {
    const key = prKey(pr);
    let row = rows.get(key);
    if (!row) {
      row = { key, pr, sources: new Set, updated: 0, tickets: [] };
      rows.set(key, row);
    }
    row.sources.add(source);
    return row;
  };
  for (const { directory, pr } of activity) {
    if (pr.state !== "merged")
      add(pr, "activity").directory ??= directory;
  }
  const listed = (pr, source) => {
    const row = add({ ...asBranchPr(pr), byOthers: source !== "mine" }, source);
    row.author ??= pr.author;
    row.updated = Math.max(row.updated, pr.updated);
    return row;
  };
  for (const pr of lists?.prs ?? [])
    listed(pr, "mine");
  for (const pr of lists?.requested ?? [])
    listed(pr, "requested");
  for (const ticket of tickets) {
    for (const pr of ticket.prs) {
      if (pr.state === "open")
        listed(pr, "sprint").tickets.push(ticket);
    }
  }
  return [...rows.values()].sort((a, b) => b.updated - a.updated);
}
function clusterByTicket(rows) {
  const clusters = [];
  const byTicket = new Map;
  for (const row of rows) {
    const ticket = row.tickets.at(0);
    if (!ticket) {
      clusters.push({ key: row.key, rows: [row] });
      continue;
    }
    let cluster = byTicket.get(ticket.id);
    if (!cluster) {
      cluster = { key: `ticket:${ticket.id}`, ticket, rows: [] };
      byTicket.set(ticket.id, cluster);
      clusters.push(cluster);
    }
    cluster.rows.push(row);
  }
  return clusters;
}
function matchesQueue(row, query) {
  const { pr, author, tickets } = row;
  return !query || [
    pr.repo,
    `#${pr.number}`,
    pr.title,
    pr.branch,
    author && `@${author}`,
    ...tickets.flatMap((ticket) => [ticket.id, ticket.title, ticket.status, ticket.assignee])
  ].join(" ").toLowerCase().includes(query.trim().toLowerCase());
}
