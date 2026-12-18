const { newSession } = require("./local-session")
const { createWorktree } = require("./worktrees")
const { prKey } = require("./generated/pr-queue")
const { valid } = require("./pr-dashboard-model")
const { openReviewPanels } = require("./panel-history")
const { sameCheckout } = require("./git-model")
const { savedValue } = require("./stores")

/** @typedef {import("./pr-dashboard-model").Ref} Ref */
/** @typedef {NonNullable<RpcResults["githubPullRequest"]["pr"]>} Detail */
/** @typedef {{pr:Detail,folders:GitState[],source:string}} Review */
/** @typedef {"new"|"reuse"|"checkout"|"stash"|"preview"} Choice */
/** @typedef {ReturnType<typeof import("./git-actions").installGit>} Git */

/** @param {Rpc} rpc @param {Ref} ref */
async function detail(rpc, ref) {
  if (!valid(ref)) throw new Error("Invalid pull request")
  const result = await rpc("githubPullRequest", { repo: ref.repo, number: ref.number })
  if (result.status !== "ok" || !result.pr || prKey(result.pr) !== prKey(ref))
    throw new Error(
      result.message ||
        (result.status === "missing"
          ? "Install the GitHub CLI."
          : result.status === "logged-out"
            ? "Sign in to the GitHub CLI."
            : "Could not load this pull request."),
    )
  return result.pr
}
/** @param {Detail} initial @param {Detail} next */
function unchanged(initial, next) {
  return (
    initial.id === next.id &&
    prKey(initial) === prKey(next) &&
    next.state === "OPEN" &&
    initial.headSha === next.headSha &&
    initial.localBranch === next.localBranch &&
    initial.base === next.base
  )
}
/** @param {TreeData} data @param {string[]} paths @param {string} repo */
async function folders(data, paths, repo) {
  /** @type {GitState[]} */
  const result = []
  for (let i = 0; i < paths.length; i += 100) {
    const batch = paths.slice(i, i + 100)
    const { repos } = await data.rpc("githubFolderRepos", { directories: batch })
    const directories = batch.filter((path) => repos[path]?.toLowerCase() === repo.toLowerCase())
    if (!directories.length) continue
    const { states } = await data.rpc("gitState", { directories, fresh: true })
    result.push(...states.filter((state) => directories.includes(state.directory)))
  }
  return result
}
/** @param {WindowContext} ctx @param {TreeData} data @param {Git} git */
function reviewCheckout(ctx, data, git) {
  const { Server, Sessions, Layout, Tabs, Store, System, Toast } = ctx.services
  const preferred = savedValue(Store, "reviewFolders", {
    list: /** @type {{project:string,directory:string}[]} */ ([]),
  })
  const bases = savedValue(Store, "reviewBases", {
    list: /** @type {{directory:string,branch:string,base:string}[]} */ ([]),
  })
  /** @param {string} directory */
  const project = (directory) => data.projects().find((item) => item.directories.includes(directory))
  /** @param {Ref} ref @param {string} source @param {boolean} scoped */
  async function inspect(ref, source, scoped) {
    const pr = await detail(data.rpc, ref)
    const paths = scoped ? project(source)?.directories || [source] : data.projects().flatMap((p) => p.directories)
    const hidden = data.prefs.options().hidden
    const states = await folders(
      data,
      Array.from(new Set([source, ...paths])).filter((p) => !!p && !hidden.has(p)),
      pr.repo,
    )
    const remembered = preferred.Get().list.find((p) => p.project === project(source)?.id)?.directory
    /** @param {GitState} state */
    function rank(state) {
      if (state.branch === pr.localBranch) return 0
      if (state.directory === remembered && !scoped) return 1
      return state.directory === source ? 2 : 3
    }
    states.sort((a, b) => rank(a) - rank(b))
    return { pr, source, folders: states }
  }
  /** @param {string} path @param {Detail} pr */
  function remember(path, pr) {
    const owner = project(path)
    if (owner)
      preferred.Set({
        list: [
          ...preferred.Get().list.filter((item) => item.project !== owner.id),
          { project: owner.id, directory: path },
        ].slice(-50),
      })
    bases.Set({
      list: [
        ...bases.Get().list.filter((item) => item.directory !== path || item.branch !== pr.localBranch),
        { directory: path, branch: pr.localBranch, base: pr.base },
      ].slice(-100),
    })
  }
  /** @param {Review} review @param {Choice} choice @param {GitState} initial @param {()=>boolean} active */
  async function execute(review, choice, initial, active) {
    const { pr } = review
    let path = initial.directory
    if (!review.folders.includes(initial)) throw new Error("Choose a folder from this review.")
    const release = git.reserve(path)
    /** @type {(()=>void)|undefined} */
    let releaseCreated
    let backup = ""
    let created = ""
    try {
      if (choice !== "preview" && choice !== "reuse") {
        const latest = await detail(data.rpc, pr)
        if (!unchanged(pr, latest)) throw new Error("The pull request changed. Reopen it before checking out.")
      }
      const fresh = (await folders(data, [path], pr.repo)).at(0)
      if (!active()) return
      if (!fresh || !sameCheckout(initial, fresh) || initial.changes !== fresh.changes)
        throw new Error("The folder changed. Check the checkout and try again.")
      if (choice === "reuse" && fresh.branch !== pr.localBranch) throw new Error("The review branch moved.")
      if (choice !== "preview" && choice !== "reuse") {
        if (choice === "new") {
          const owner = project(path)
          if (!owner) throw new Error("Refresh the worktree list before creating a review worktree.")
          const known = new Set(data.projects().flatMap((p) => p.directories))
          path = await createWorktree(Server, owner.id, path)
          if (known.has(path)) throw new Error("Could not verify the new worktree.")
          created = path
          if (!active()) return
          releaseCreated = git.reserve(path)
        } else if (git.busy(path)) throw new Error("Wait for the agent in this folder to finish.")
        if (choice === "stash") {
          const saved = await data.rpc("gitDiscardAll", { directory: path })
          backup = saved.stashBackup || ""
          if (!saved.ok || saved.remaining?.length || !backup)
            throw new Error(saved.output || "Could not safely back up all changes.")
          if (!active()) return
          const clean = (await folders(data, [path], pr.repo)).at(0)
          if (!clean || !sameCheckout(fresh, clean) || clean.changes)
            throw new Error("The checkout changed after the backup.")
        }
        if (!active()) return
        if (git.busy(path)) throw new Error("Wait for the agent in this folder to finish.")
        const result = await data.rpc("githubReviewCheckout", {
          directory: path,
          runID: System.RandomId(),
          repo: pr.repo,
          number: pr.number,
        })
        if (!result.ok)
          throw new Error(
            result.reason === "worktree"
              ? `Branch already open in ${result.worktree}`
              : result.output || "Could not check out this pull request.",
          )
        const after = (await folders(data, [path], pr.repo)).at(0)
        if (!after || after.branch !== pr.localBranch || after.head !== pr.headSha)
          throw new Error("The checkout differs from the reviewed revision. Inspect the folder before continuing.")
      }
      if (!active()) return
      if (choice !== "preview") remember(path, pr)
      const here = Sessions.Routed()
      const sessionId =
        choice === "reuse" && here?.serverId === "local" && here.directory === path
          ? here.id
          : await newSession(Server, path)
      if (!active()) return
      if (here?.id !== sessionId) Tabs.Open({ server: "local", sessionId })
      openReviewPanels(Layout, pr, sessionId)
      return true
    } finally {
      releaseCreated?.()
      release()
      if (created) void data.refresh()
      else if (choice !== "preview") data.refreshFolder(path)
      if (backup) Toast.Show({ title: "Backup kept in Git activity", description: backup })
      if (created && !active()) Toast.Show({ title: "Review worktree created", description: created })
    }
  }
  return { inspect, execute }
}
module.exports = { reviewCheckout, unchanged, folders }
