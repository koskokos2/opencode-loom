const { status } = require("./model")
const { prQueue, readiness, prKey } = require("./generated/pr-queue")
const { githubLink } = require("./palette-model")
const { failureHeadline } = require("./generated/git-recovery")

/** @typedef {{key:string,version:string,until:number}} Rule */
/** @typedef {{key:string,version:string,title:string,detail:string,priority:"needs"|"ready"|"running",checking?:boolean} & (
 * {kind:"session",folder:Folder,item:Item,request?:string} |
 * {kind:"collision",conflict:Collision} |
 * {kind:"failure",run:import("./git-actions").Run} |
 * {kind:"pr",pr:BranchPr} |
 * {kind:"git",folder:Folder})} Notice */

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
    const state = item.status === "error" ? "error" : status(item, unread)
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
          ? "Running"
          : "Unread"
    sessions.push({
      kind: "session",
      folder,
      item,
      request: child?.id,
      key: "session:" + item.id,
      version: JSON.stringify([state, item.updated, child?.id, child?.updated, item.status]),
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
      version: `${pr.headSha}:${state}:${at}`,
    })
  }
  for (const { pr, key, updated, sources } of prQueue(lists, branches, [])) {
    if (tracked.has(key)) continue
    if (pr.state !== "open" || !githubLink(pr)) continue
    const review = sources.has("requested")
    const comments = pr.byOthers ? "" : unreadOf(pr)
    const state = readiness(pr, !!comments)
    if (!review && (!state || state === "waiting" || (pr.byOthers && !pr.waiting))) continue
    const checking = pr.checks === "PENDING" || pr.checks === "EXPECTED"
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
      checking: pr.checks ? checking : undefined,
      version: JSON.stringify([
        pr.headSha,
        pr.checks,
        pr.review,
        pr.waiting,
        pr.mergeState,
        pr.othersCommentedAt,
        updated || undefined,
        review,
      ]),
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

/** @param {Notice[]} entries @param {Rule[]} rules @param {number} now */
function partition(entries, rules, now) {
  const live = new Map(entries.map((row) => [row.key, row]))
  const keep = rules.filter((rule) => {
    if (rule.until > 0) return rule.until > now
    const row = live.get(rule.key)
    if (!row) return true
    return rule.until === -1 ? row.checking !== false : rule.version === row.version
  })
  const sleeping = new Set(keep.map((rule) => rule.key))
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
module.exports = { notices, partition, midnight, afterChecks }
