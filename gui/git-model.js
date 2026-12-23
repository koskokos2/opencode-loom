/** @typedef {"pull"|"push"|"switch"|"merge"|"rebase"|"discard"|"commit"|"draft"|"stage"|"unstage"|"remove"|"review"} GitAction */
/** @typedef {import("../src/rpc/git-types").GitBranch} Branch */
/** @typedef {{current?:string,defaultBranch?:string,home?:string,branches:Branch[]}} Branches */
/** @typedef {{action:GitAction,directory:string,branch?:string,head?:string,upstream?:string,tracking?:string,target?:Branch,base?:string,stash?:boolean}} Plan */

/** @type {Record<GitAction,string>} */
const labels = {
  stage: "Stage changes",
  unstage: "Unstage changes",
  commit: "Commit",
  draft: "Draft commit message",
  pull: "Pull",
  push: "Push",
  switch: "Switch branch",
  merge: "Merge",
  rebase: "Rebase",
  discard: "Discard changes",
  remove: "Delete worktree",
  review: "Review PR",
}
/** @param {GitState} state @returns {GitAction[]} */
function actions(state) {
  const choices = /** @type {GitAction[]} */ (state.branch ? ["pull", "push", "switch", "merge", "rebase"] : ["switch"])
  if (state.changes) choices.push("discard")
  return choices
}
/** @param {string} path */
function normalize(path) {
  const p = path.replace(/\\/g, "/").replace(/\/+$/, "")
  return /^[a-z]:/i.test(p) ? p.toLowerCase() : p
}
/** @param {string} directory @param {Project[]} projects @param {LocalSession[]} sessions @param {Set<string>} running */
function busyInside(directory, projects, sessions, running) {
  const path = normalize(directory)
  const roots = projects.flatMap((p) => p.directories).map(normalize)
  const root =
    roots.filter((r) => path === r || path.startsWith(r + "/")).sort((a, b) => b.length - a.length)[0] ?? path
  const nested = roots.filter((r) => r.startsWith(root + "/"))
  return sessions.some((s) => {
    if (!s.busy && s.status !== "busy" && !s.status?.startsWith("waiting") && !running.has(s.id)) return false
    const here = normalize(s.directory)
    return (here === root || here.startsWith(root + "/")) && !nested.some((r) => here === r || here.startsWith(r + "/"))
  })
}

/** @param {Branches} list @param {string} [preferred] */
function branchOptions(list, preferred) {
  const base =
    list.home ||
    preferred ||
    list.defaultBranch ||
    ["main", "master"].find((name) => list.branches.some((b) => b.name === name || b.name === "origin/" + name))
  const locals = new Map(list.branches.filter((b) => !b.remote).map((b) => [b.name, b]))
  const options = list.branches.filter((b) =>
    b.remote ? !locals.has(b.name.slice(b.name.indexOf("/") + 1)) : b.name !== list.current,
  )
  const first = locals.get(base || "") || options.find((b) => b.name === "origin/" + base)
  return options.sort((a, b) => Number(b === first) - Number(a === first))
}

/** @param {Pick<Plan,"directory"|"head"|"upstream"|"branch"|"tracking">} plan @param {GitState} state */
function sameCheckout(plan, state) {
  return (
    plan.directory === state.directory &&
    plan.branch === state.branch &&
    plan.head === state.head &&
    plan.upstream === state.upstream &&
    plan.tracking === state.tracking
  )
}
// Pull and merge can be invoked from a cached sidebar row. If the label
// no longer describes the target, show the fresh plan before proceeding.
/** @param {Plan} plan @param {GitState|undefined} shown @param {boolean} agents */
function needsConfirmation(plan, shown, agents) {
  if (agents && plan.action !== "push") return true
  if (plan.stash) return plan.action !== "pull" && plan.action !== "switch"
  if (plan.action === "switch") return false
  if (!shown || !sameCheckout(plan, shown)) return true
  if (plan.action === "pull" || plan.action === "push") return false
  if (plan.action === "rebase" && plan.base && plan.base === shown.base)
    return !!(plan.upstream || plan.tracking) && plan.upstream !== `origin/${plan.base}`
  if (plan.action === "merge" && plan.base && plan.base === shown.base) return false
  return true
}
/** @param {Plan} plan @param {string} output */
function canStash(plan, output) {
  return (
    !plan.stash &&
    (plan.action === "pull" || plan.action === "switch") &&
    /would be overwritten by (?:merge|checkout)|commit your changes or stash them|commit or stash them|cannot pull with rebase/i.test(
      output,
    )
  )
}
/** @param {LocalSession[]} sessions @param {string} current @param {number} now */
function priorities(sessions, current, now) {
  /** @type {Map<string,1|3>} */
  const active = new Map()
  /** @type {Map<string,number>} */
  const recent = new Map()
  for (const s of sessions) {
    if (s.busy || s.status === "busy") active.set(s.directory, 1)
    else if (s.idle && s.idle > now - 86400000) recent.set(s.directory, Math.max(s.idle, recent.get(s.directory) || 0))
  }
  for (const [path] of Array.from(recent)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10))
    active.set(path, 1)
  if (current) active.set(current, 3)
  return active
}
/** @param {string[]} directories @param {Map<string,1|3>} activity @param {Map<string,BranchPr>} prs @param {boolean} urgent @returns {RpcInput<"gitState">} */
function statusInput(directories, activity, prs, urgent) {
  const bases = directories.flatMap((directory) => {
    const pr = prs.get(directory)
    return pr && pr.state !== "merged"
      ? [
          {
            directory,
            branch: pr.branch,
            ...(pr.base ? { base: pr.base } : {}),
            ...(pr.headSha ? { head: pr.headSha } : {}),
          },
        ]
      : []
  })
  return {
    directories,
    bases,
    fresh: true,
    priorities: Object.fromEntries(
      directories.map((path) => {
        const rank = activity.get(path) || 0
        return [path, urgent && rank < 2 ? 2 : rank]
      }),
    ),
  }
}
// The server reads at most this many folders per request and ignores the rest.
const FOLDER_BATCH = 100
/** @param {string[]} directories */
function folderBatches(directories) {
  const count = Math.ceil(directories.length / FOLDER_BATCH)
  return Array.from({ length: count }, (_, i) => directories.slice(i * FOLDER_BATCH, (i + 1) * FOLDER_BATCH))
}
module.exports = {
  labels,
  actions,
  busyInside,
  branchOptions,
  sameCheckout,
  needsConfirmation,
  canStash,
  priorities,
  statusInput,
  folderBatches,
}
