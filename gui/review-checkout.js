const { newSession } = require("./local-session")
const { createWorktree } = require("./worktrees")
const { prKey } = require("./generated/pr-queue")
const { valid } = require("./pr-dashboard-model")
const { hasRepo } = require("./pr-repo")
const { openReviewPanels } = require("./panel-history")
const { sameCheckout } = require("./git-model")
const { savedValue } = require("./stores")
const { hookWarning } = require("./git-notice")
const { reviewFailures, stopped, LOST } = require("./review-failure")

const LOST_BACKUP =
  "Lost contact with the Loom server during the backup. Your changes may already be in a stash. Check Git activity for a backup before retrying."

/** @typedef {import("./pr-dashboard-model").Ref} Ref */
/** @typedef {NonNullable<RpcResults["githubPullRequest"]["pr"]>} Detail */
/** @typedef {{pr:Detail,folders:GitState[],source:string,scoped:boolean}} Review */
/** @typedef {"new"|"reuse"|"update"|"checkout"|"stash"|"preview"} Choice */
/** @typedef {ReturnType<typeof import("./git-actions").installGit>} Git */
/** A checkout that finished after its dialog closed. @typedef {{path:string,open:()=>Promise<void>,notice?:HookNotice}} Finished */
/** A checkout that worked although its hook failed. @typedef {{warning:string,show:()=>void}} HookNotice */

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
/** The paths that are checkouts of the PR's repository. @param {TreeData} data @param {string[]} paths @param {Detail} pr
 * @param {boolean} [compare] Counts commits against the PR where Git has no upstream to compare with. */
async function folders(data, paths, pr, compare = false) {
  /** @type {GitState[]} */
  const result = []
  for (let i = 0; i < paths.length; i += 100) {
    const batch = paths.slice(i, i + 100)
    const found = await data.rpc("githubFolderRepos", { directories: batch })
    const directories = batch.filter((path) => hasRepo(pr, found, path))
    if (!directories.length) continue
    const { states } = await data.rpc("gitState", {
      directories,
      fresh: true,
      ...(compare && pr.localBranch && pr.headSha
        ? { bases: directories.map((directory) => ({ directory, branch: pr.localBranch, head: pr.headSha })) }
        : {}),
    })
    result.push(...states.filter((state) => directories.includes(state.directory)))
  }
  return result
}
/** @param {WindowContext} ctx @param {TreeData} data @param {Git} git */
function reviewCheckout(ctx, data, git) {
  const { Server, Sessions, Layout, Tabs, Store, System, Toast } = ctx.services
  const failures = reviewFailures(ctx, git)
  /** Review worktrees still without their PR, by project and PR. @type {Map<string,{path:string,head?:string}>} */
  const unfinished = new Map()
  const preferred = savedValue(Store, "reviewFolders", {
    list: /** @type {{project:string,directory:string}[]} */ ([]),
  })
  const bases = savedValue(Store, "reviewBases", {
    list: /** @type {{directory:string,branch:string,base:string}[]} */ ([]),
  })
  /** @param {string} directory */
  const project = (directory) => data.projects().find((item) => item.directories.includes(directory))
  /** @param {string} owner @param {Ref} pr */
  const attempt = (owner, pr) => JSON.stringify([owner, prKey(pr)])
  /** @param {Ref} ref @param {string} source @param {boolean} scoped */
  async function inspect(ref, source, scoped) {
    const pr = await detail(data.rpc, ref)
    const paths = scoped ? project(source)?.directories || [source] : data.projects().flatMap((p) => p.directories)
    const hidden = data.prefs.options().hidden
    // The worktree list may not have caught up with one an earlier attempt created.
    const kept = data.projects().flatMap(({ id }) => {
      const left = (!scoped || project(source)?.id === id) && unfinished.get(attempt(id, pr))
      return left ? [left.path] : []
    })
    const found = await folders(data, Array.from(new Set([source, ...paths, ...kept])).filter(Boolean), pr, true)
    // Git won't check the PR's branch out a second time, so a hidden folder that has it is still the place to go.
    const states = found.filter(
      (state) => state.directory === source || state.branch === pr.localBranch || !hidden.has(state.directory),
    )
    const remembered = preferred.Get().list.find((p) => p.project === project(source)?.id)?.directory
    /** @param {GitState} state */
    function rank(state) {
      if (state.branch === pr.localBranch) return 0
      if (state.directory === remembered && !scoped) return 1
      return state.directory === source ? 2 : 3
    }
    states.sort((a, b) => rank(a) - rank(b))
    return { pr, source, scoped, folders: states }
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
  // An idle session or a commit made there since means someone else is using it.
  /** @param {string} key @param {Detail} pr */
  async function reusable(key, pr) {
    const left = unfinished.get(key)
    if (!left || git.busy(left.path) || data.index.list().some((s) => s.directory === left.path)) return
    const state = (await folders(data, [left.path], pr)).at(0)
    if (state && !state.branch && !state.changes && state.head === left.head) return state
  }
  /** @param {Detail} pr @param {string} sessionId */
  function show(pr, sessionId) {
    if (Sessions.Routed()?.id !== sessionId) Tabs.Open({ server: "local", sessionId })
    openReviewPanels(Layout, pr, sessionId)
  }
  /** @param {Detail} pr @param {string} path @param {HookNotice} [notice] @param {string} [sessionId] @returns {Finished} */
  const finished = (pr, path, notice, sessionId) => ({
    path,
    ...(notice ? { notice } : {}),
    open: async () => {
      try {
        show(pr, sessionId || (await newSession(Server, path)))
      } catch {
        Toast.Error("Could not open the review.")
      }
    },
  })
  /** @param {Detail} pr @param {GitState} state @param {string} output @returns {HookNotice|undefined} */
  function hookNotice(pr, state, output) {
    const warning = hookWarning(output)
    if (!warning) return
    /** @type {import("./git-actions").Run} */
    const run = {
      plan: { directory: state.directory, action: "review" },
      title: `Check out PR #${pr.number}`,
      runID: System.RandomId(),
      at: System.Now(),
      state,
      output,
      done: { ok: true, output },
    }
    return { warning, show: () => git.show(run) }
  }
  /** @param {number} number @param {Pick<Finished,"path"|"notice"> & Partial<Finished>} review */
  function announce(number, { path, open, notice }) {
    // Desktop ignores a duration, and this is the only way back to the review.
    Toast.Show({
      variant: "success",
      title: `Checked out #${number} in ${path.split(/[\\/]/).at(-1) || path}`,
      description: notice?.warning ?? path,
      persistent: true,
      actions: [
        ...(open ? [{ label: "Open review", run: () => void open() }] : []),
        ...(notice
          ? [/** @type {ToastAction} */ ({ label: "Show output", variant: "secondary", run: notice.show })]
          : []),
      ],
    })
  }
  /** Resolves true once the review is on screen. Closing the dialog cancels it until it changes something, after
   * which it finishes on its own.
   * @param {Review} review @param {Choice} choice @param {GitState} initial @param {()=>boolean} active
   * @returns {Promise<true|Finished|undefined>} */
  async function execute(review, choice, initial, active) {
    const { pr } = review
    let path = initial.directory
    let state = initial
    if (!review.folders.includes(initial)) throw new Error("Choose a folder from this review.")
    const switches = choice !== "preview" && choice !== "reuse"
    const name = `${pr.repo}#${pr.number}`
    const release = git.reserve(path)
    /** @type {(()=>void)|undefined} */
    let releaseCreated
    let backup = ""
    let worktree = ""
    /** @type {HookNotice|undefined} */
    let notice
    try {
      if (switches) {
        const latest = await detail(data.rpc, pr)
        if (!unchanged(pr, latest)) throw new Error("The pull request changed. Check it and try again.")
      }
      const fresh = (await folders(data, [path], pr)).at(0)
      if (!active()) return
      // An agent may go on working in a folder that only gets a new session or lends a new worktree its commit.
      const changes = switches && choice !== "new"
      if (!fresh || (changes && (!sameCheckout(initial, fresh) || initial.changes !== fresh.changes)))
        throw new Error("The folder changed. Check the checkout and try again.")
      if ((choice === "reuse" || choice === "update") && fresh.branch !== pr.localBranch)
        throw new Error("The review branch moved.")
      if (switches) {
        if (choice === "new") {
          const owner = project(path)
          if (!owner) throw new Error("Refresh the worktree list before creating a review worktree.")
          const key = attempt(owner.id, pr)
          const left = await reusable(key, pr)
          if (!active()) return
          if (left) state = left
          else {
            unfinished.delete(key)
            const known = new Set(data.projects().flatMap((p) => p.directories))
            const created = await createWorktree(Server, owner.id, path).catch((/** @type {unknown} */ error) => {
              throw failures.record({
                pr,
                directory: path,
                state: fresh,
                action: `create a new worktree of this folder to check out pull request ${name} for review`,
                output: error instanceof Error ? error.message : "Could not create a worktree",
                details: [
                  {
                    label: "How Loom runs it",
                    text: "asks OpenCode to create and register the worktree from this folder; the PR is checked out there afterwards",
                  },
                ],
              })
            })
            if (known.has(created)) throw new Error("Could not verify the new worktree.")
            unfinished.set(key, { path: created, head: fresh.head })
            state = { directory: created, head: fresh.head, changes: 0, watched: false }
            path = created
          }
          path = worktree = state.directory
          releaseCreated = git.reserve(path)
        } else if (git.busy(path)) throw new Error("Wait for the agent in this folder to finish.")
        if (choice === "stash") {
          const saved = await data.rpc("gitDiscardAll", { directory: path }).catch(() => undefined)
          if (!saved)
            throw failures.record({
              pr,
              directory: path,
              state,
              action: `back up the local changes in this folder before checking out pull request ${name}`,
              output: LOST_BACKUP,
              unconfirmed: true,
            })
          backup = saved.stashBackup || ""
          // Nested repositories stay where they are, and the checkout leaves them alone.
          const left = saved.remaining?.filter((item) => !item.endsWith("/")) ?? []
          const lost = !backup && /^Saved working directory/m.test(saved.output)
          if (!saved.ok || left.length || lost)
            throw failures.record({
              pr,
              directory: path,
              state,
              action: `back up the local changes in this folder before checking out pull request ${name}`,
              output: saved.output,
              message: left.length
                ? `Git can't back up ${left.slice(0, 3).join(", ")}${left.length > 3 ? ` and ${left.length - 3} more` : ""}. Commit or discard those changes first.`
                : (!saved.ok && saved.output) || "Could not safely back up all changes.",
              backup,
            })
          const clean = (await folders(data, [path], pr)).at(0)
          // The server refuses the checkout itself if anything but nested repositories is left.
          if (!clean || !sameCheckout(fresh, clean)) throw new Error("The checkout changed after the backup.")
        }
        if (git.busy(path)) throw new Error("Wait for the agent in this folder to finish.")
        /** @type {RpcResults["githubReviewCheckout"]|undefined} */
        const result = await data
          .rpc("githubReviewCheckout", {
            directory: path,
            runID: System.RandomId(),
            repo: pr.repo,
            number: pr.number,
          })
          .catch(() => undefined)
        if (!result?.ok) {
          const reason = result && stopped(result, pr)
          throw failures.record({
            pr,
            directory: path,
            state,
            action: `check out pull request ${name} in this folder to review it`,
            command: `gh pr checkout ${pr.number} --repo ${pr.repo} --branch ${pr.localBranch}`,
            output: result?.output ?? LOST,
            message: reason,
            backup,
            details: reason ? [{ label: "Why Loom stopped", text: reason }] : [],
            unconfirmed: !result,
          })
        }
        const after = (await folders(data, [path], pr)).at(0)
        if (!after || after.branch !== pr.localBranch || after.head !== pr.headSha)
          throw new Error("The checkout differs from the reviewed revision. Inspect the folder before continuing.")
        worktree = ""
        for (const [key, left] of unfinished) if (left.path === path) unfinished.delete(key)
        failures.resolved(pr)
        notice = hookNotice(pr, after, result.output)
      }
      if (switches || (active() && choice === "reuse")) remember(path, pr)
      if (!active()) return switches ? finished(pr, path, notice) : undefined
      const here = Sessions.Routed()
      const stays = (choice === "reuse" || choice === "update") && here?.serverId === "local" && here.directory === path
      const sessionId = stays ? here.id : await newSession(Server, path)
      if (!active()) return switches ? finished(pr, path, notice, sessionId) : undefined
      show(pr, sessionId)
      if (notice) announce(pr.number, { path, notice })
      return true
    } catch (error) {
      if (worktree && error instanceof Error)
        error.message = `The new worktree was kept at ${worktree}. Trying again reuses it unless it changes.\n${error.message}`
      throw error
    } finally {
      releaseCreated?.()
      release()
      if (path !== initial.directory) void data.refresh()
      else if (choice !== "preview") data.refreshFolder(path)
      if (backup) Toast.Show({ title: "Backup kept in Git activity", description: backup })
    }
  }
  return { inspect, execute, announce, notify: failures.notify }
}
module.exports = { reviewCheckout, unchanged, folders }
