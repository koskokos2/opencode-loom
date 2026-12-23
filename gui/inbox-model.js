const { status } = require("./model")
const {
  prQueue,
  readiness,
  prKey,
  noticeVersion,
  continueSnooze,
  checksState,
  checksWait,
} = require("./generated/pr-queue")
const { githubLink } = require("./palette-model")
const { failureHeadline } = require("./generated/git-recovery")

/** @typedef {{key:string,version:string,until:number}} Rule */
/** @typedef {{key:string,version:string,title:string,detail:string,priority:"needs"|"ready"|"running",checks?:import("./generated/pr-queue").ChecksState} & (
 * {kind:"session",folder:Folder,item:Item,request?:string} |
 * {kind:"collision",conflict:Collision} |
 * {kind:"failure",run:import("./git-actions").Run} |
 * {kind:"pr",pr:BranchPr} |
 * {kind:"git",folder:Folder})} Notice */

const REQUESTS = "requests\n"
/** Who is waiting in a session, its subagents included, and on what. Statuses carry no request IDs.
 * @param {TreeData} data @param {Item} item */
function waitingRequests(data, item) {
  if (!item.status?.startsWith("waiting")) return []
  const waiting = (data.agents.children.get(item.id) ?? []).filter((s) => s.status?.startsWith("waiting"))
  const own = waiting.some((s) => s.status === item.status) ? [] : [item]
  return [...own, ...waiting].map((s) => `${s.id} ${s.status}`)
}
/** @param {string[]} requests */
const requestVersion = (requests) => REQUESTS + requests.join("\n")
/** @param {string} version @returns {string[]|undefined} */
function requestsIn(version) {
  if (version.startsWith(REQUESTS)) return version.slice(REQUESTS.length).split("\n")
}

/** @param {TreeData} data @param {PullRequests|undefined} lists @param {Iterable<import("./git-actions").Run>} [failures] @param {import("./pr-merges").Entry[]} [merges]
 * @param {(pr:BranchPr)=>string} [unreadOf] A PR's unread conversation comments. */
function notices(data, lists, failures = [], merges = [], unreadOf = () => "") {
  const { groups, pinned } = data.groups()
  const hidden = data.prefs.options().hidden
  const unread = data.unread()
  /** @type {Notice[]} */
  const entries = []
  const folders = groups.filter((group) => group.path && !hidden.has(group.path))
  for (const run of failures) {
    const { directory, action } = run.plan
    const folder = folders.find((f) => f.path === directory)
    if (!folder) continue
    entries.push({
      kind: "failure",
      priority: "needs",
      key: `failure:${directory}:${action}`,
      version: run.runID,
      run,
      title: `${folder.name} · ${run.title}${run.unconfirmed ? " · Result unknown" : " failed"}`,
      detail: failureHeadline(run.output) || "Show Git output",
    })
  }
  for (const conflict of data.agents.conflicts()) {
    const folder = folders.find((group) => group.path === conflict.directory)
    if (!folder) continue
    entries.push({
      kind: "collision",
      priority: "needs",
      conflict,
      key: "collision:" + JSON.stringify([conflict.directory, conflict.file]),
      version: JSON.stringify(conflict.rows.map((row) => [row.id, row.at])),
      title: data.agents.title(conflict),
      detail: folder.name + " · Compare edits",
    })
  }
  /** @type {Notice[]} */
  const sessions = []
  /** @param {Folder} folder @param {Item} item */
  function session(folder, item) {
    if (item.draft || hidden.has(folder.path)) return
    const state = status(item, unread)
    if (!state) return
    const waiting = state === "waiting"
    const child = waiting ? data.agents.children.get(item.id)?.find((s) => s.status === item.status) : undefined
    const reason = waiting
      ? item.status === "waiting-question"
        ? "Question"
        : "Permission requested"
      : state === "error"
        ? "Failed"
        : state === "running"
          ? item.busy || item.status === "busy"
            ? "Running"
            : "Running in the background"
          : "Unread"
    sessions.push({
      kind: "session",
      folder,
      item,
      request: child?.id,
      key: "session:" + item.id,
      version: waiting
        ? requestVersion(waitingRequests(data, item))
        : JSON.stringify([state, item.updated, item.status]),
      priority: waiting || state === "error" ? "needs" : state === "running" ? "running" : "ready",
      title: item.title,
      detail: folder.name + " · " + reason,
    })
  }
  for (const { group, item } of pinned) session(group, item)
  for (const folder of folders) for (const item of folder.items) session(folder, item)
  sessions.sort((a, b) => (a.kind === "session" && b.kind === "session" ? b.item.updated - a.item.updated : 0))
  entries.push(...sessions)

  const branches = folders.flatMap((folder) => {
    const pr = data.prs.get(folder.path)
    return pr ? [{ directory: folder.path, pr }] : []
  })
  const tracked = new Set(merges.map((item) => item.key))
  for (const { key, pr, state, at } of merges) {
    if (state === "merged") continue
    entries.push({
      kind: "pr",
      key: "pr:" + key,
      pr,
      title: `${pr.repo} #${pr.number} · ${pr.title}`,
      detail: require("./pr-merges").mergeLabel(state, pr.number),
      priority: state === "failed" ? "needs" : "running",
      checks: "finished",
      version: `${pr.headSha}:${state}:${at}`,
    })
  }
  // The message says that one of the two lists failed.
  const requestsLoaded = lists?.status === "ok" && !lists.message
  // GitHub leaves every status empty on a PR without reviews or checks, so only the lists know that they loaded.
  const statusesLoaded = (lists?.status === "ok" && lists.partial === false) || undefined
  for (const { pr, key, updated, sources } of prQueue(lists, branches, [])) {
    if (tracked.has(key)) continue
    if (pr.state !== "open" || !githubLink(pr)) continue
    const review = sources.has("requested")
    const comments = pr.byOthers ? "" : unreadOf(pr)
    const state = readiness(pr, !!comments)
    const loaded = (updated > 0 && statusesLoaded) || undefined
    if (!review && (!state || state === "waiting" || (pr.byOthers && !pr.waiting))) continue
    const reason = review
      ? "Review requested"
      : state === "ready"
        ? "Ready to merge"
        : state === "running"
          ? "Checks running"
          : state === "unresolved"
            ? pr.waiting
              ? "Awaiting your reply"
              : comments
            : pr.mergeState === "DIRTY"
              ? "Merge conflicts"
              : pr.review === "CHANGES_REQUESTED"
                ? "Changes requested"
                : "Checks failed"
    entries.push({
      kind: "pr",
      key: "pr:" + key,
      pr,
      checks: checksState(pr, loaded),
      version: noticeVersion(pr, updated, review || (requestsLoaded ? false : undefined), loaded),
      priority: review ? "needs" : state === "ready" ? "ready" : state === "running" ? "running" : "needs",
      title: `${pr.repo} #${pr.number} · ${pr.title}`,
      detail: [pr.branch, reason].filter(Boolean).join(" · "),
    })
  }
  for (const folder of folders) {
    const state = data.git.get(folder.path)
    if (!state?.ahead) continue
    entries.push({
      kind: "git",
      key: "git:" + folder.path,
      folder,
      priority: "ready",
      version: `${state.head}:${state.ahead}`,
      title: folder.name,
      detail: [state.branch, `${state.ahead} unpushed`].filter(Boolean).join(" · "),
    })
  }
  return entries
}

/** @param {Notice[]} entries @param {Rule[]} rules @param {number} now @param {ReturnType<typeof checksWait>} [wait] */
function partition(entries, rules, now, wait = checksWait()) {
  const live = new Map(entries.map((row) => [row.key, row]))
  /** @param {Rule} rule */
  function covers(rule) {
    const requests = requestsIn(live.get(rule.key)?.version ?? "")
    const snoozed = new Set(requestsIn(rule.version))
    return !!requests?.every((request) => snoozed.has(request))
  }
  const keep = rules.flatMap((rule) => {
    if (rule.until > 0) return rule.until > now ? [rule] : []
    const row = live.get(rule.key)
    // These end when their request does, which a busy or missing status alone doesn't show.
    if (!row || (rule.until === 0 && requestsIn(rule.version))) return [rule]
    if (rule.until === -1) return wait.over(rule.key, rule.version, row.version, row.checks, now) ? [] : [rule]
    const version = row.kind === "pr" ? continueSnooze(rule.version, row.version) : row.version
    if (version === rule.version) return [rule]
    return row.kind === "pr" && version ? [{ ...rule, version }] : []
  })
  const sleeping = new Set(
    keep.filter((rule) => rule.until !== 0 || !requestsIn(rule.version) || covers(rule)).map((rule) => rule.key),
  )
  const visible = entries.filter((row) => !sleeping.has(row.key))
  const snoozed = entries.filter((row) => sleeping.has(row.key))
  return { keep, visible, snoozed, needs: visible.filter((row) => row.priority === "needs") }
}

// Rune's JS clock can use UTC. Ask Desktop for the local calendar day so
// "tomorrow" also works across a daylight saving time change.
/** @param {number} now @param {(time:number)=>string} day */
function midnight(now, day) {
  const today = day(now)
  let lo = now,
    hi = now + 30 * 60 * 60 * 1000
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2)
    if (day(mid) === today) lo = mid
    else hi = mid
  }
  return hi
}

/** @param {Rule[]} rules @param {Pick<BranchPr,"repo"|"number"|"checks">[]} prs */
function afterChecks(rules, prs) {
  if (!rules.some((rule) => rule.until === -1)) return rules
  const finished = new Set(
    prs
      .filter((pr) => pr.checks === "SUCCESS" || pr.checks === "ERROR" || pr.checks === "FAILURE")
      .map((pr) => "pr:" + prKey(pr)),
  )
  return rules.filter((rule) => rule.until !== -1 || !finished.has(rule.key))
}
module.exports = { notices, partition, midnight, afterChecks, waitingRequests, requestVersion, requestsIn }
