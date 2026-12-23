const { panelRoute } = require("./panel-history")
const { prKey } = require("./generated/pr-queue")
/** @typedef {import("./changes-embed").Binding} Binding */
/** @typedef {import("./pr-history").Detail} Detail */
/** What a PR's diff is read from. @typedef {Pick<Detail,"repo"|"number"|"id"|"viewer"|"headSha"|"base"|"baseSha"|"branch"|"fork">} Revision */
/** @typedef {(ref:{repo:string,number:number})=>{pr:Revision,at:number}|undefined} Known */
/** @typedef {{directory:string,repo:string,number:number,branch:string,base:string,baseSha?:string,headSha:string,commits:RpcResults["gitCommits"]}} Source */

/** @param {Rpc} rpc @param {Revision} pr @param {string} directory @param {()=>boolean} active @returns {Promise<Source|undefined>} */
async function localSource(rpc, pr, directory, active) {
  if (!active()) return
  if (!pr.headSha || !pr.base) throw Error("Could not verify the PR revision.")
  const ref = { repo: pr.repo, number: pr.number }
  const { base, baseSha, headSha, branch } = pr
  const fetched = await rpc("gitFetchPr", { ...ref, directory, base, baseSha, headSha })
  if (!active()) return
  if (!fetched.ok || fetched.head !== headSha)
    throw Error("The clone or PR revision changed. Check the remote and retry.")
  const commits = await rpc("gitCommits", { directory, head: headSha, base, baseSha })
  if (!active()) return
  if (commits.head !== headSha || !commits.from || (baseSha && commits.baseSha !== baseSha))
    throw Error("The clone lacks the commits needed for this comparison.")
  return { ...ref, directory, branch, base, baseSha, headSha, commits }
}
/** @param {TreeData} data @param {string} directory @param {string|undefined} branch
 * @param {{directory:string,branch:string,base:string}[]} saved */
function workingBase(data, directory, branch, saved) {
  const current = branch ?? data.git.get(directory)?.branch
  if (!current) return
  const pr = data.prs.get(directory)
  if (pr?.branch === current && pr.state !== "merged" && pr.base)
    return { base: pr.base, ...(pr.baseSha ? { baseSha: pr.baseSha } : {}) }
  const match = saved.find((item) => item.directory === directory && item.branch === current)
  if (match) return { base: match.base }
}
/** The visible folders with a remote on the repository, in sidebar order after the session's own.
 * @param {TreeData} data @param {string} directory @param {string} name @param {()=>boolean} active */
async function clonesOf(data, directory, name, active) {
  const hidden = data.prefs.options().hidden
  const paths = Array.from(new Set([directory, ...data.projects().flatMap((p) => p.directories)])).filter(
    (p) => p && !hidden.has(p),
  )
  const repo = name.toLowerCase()
  const folders = []
  for (let i = 0; i < paths.length && active(); i += 100) {
    const directories = paths.slice(i, i + 100)
    const { repos, remotes } = await data.rpc("githubFolderRepos", { directories })
    for (const path of directories)
      if ((remotes?.[path] ?? [repos[path] || ""]).some((r) => r.toLowerCase() === repo)) folders.push(path)
  }
  return folders
}
/** The folder already in use stays while it still has the repository. Otherwise a folder on the PR's branch comes
 * first, then the session's own folder, then any other clone.
 * @param {TreeData} data @param {string} directory @param {Revision} pr @param {string|undefined} used @param {()=>boolean} active */
async function bestClone(data, directory, pr, used, active) {
  const folders = await clonesOf(data, directory, pr.repo, active)
  if (used && folders.includes(used)) return used
  const rank = (/** @type {string} */ path) =>
    (pr.branch && data.git.get(path)?.branch === pr.branch ? 0 : 2) + (path === directory ? 0 : 1)
  return folders.sort((a, b) => rank(a) - rank(b))[0]
}
/** @typedef {{source?:Source,pr?:Revision}} Shown */
/** What the page needs to know about the PR it shows. @param {Shown} shown */
function pagePr({ source, pr }) {
  return {
    branch: pr?.branch,
    headSha: pr?.headSha,
    review: pr?.viewer && pr.headSha ? { id: pr.id, headSha: pr.headSha } : undefined,
    comparison: source
      ? { directory: source.directory, headSha: source.headSha, base: source.base, baseSha: source.baseSha }
      : undefined,
  }
}
/** @param {Revision|undefined} a @param {Revision} b */
const samePr = (a, b) =>
  a?.id === b.id &&
  a.headSha === b.headSha &&
  a.base === b.base &&
  a.baseSha === b.baseSha &&
  a.branch === b.branch &&
  a.viewer === b.viewer
const CHECK_SECONDS = 30
const FOCUS_AGE_MS = 15000
const KEPT = 8
/** Keeps a PR's Changes tab on the PR's latest commits. New commits are fetched first and then offered to the page,
 * which keeps the diff it shows until it accepts them.
 * @param {WindowContext} ctx @param {TreeData} data @param {(binding:Binding,message:object)=>boolean} send
 * @param {(pr:Detail)=>void} [seen] Hears what GitHub last said about the PR.
 * @param {Known} [known] What the PR panel last read, so the diff opens without waiting for GitHub. */
function sources(ctx, data, send, seen, known) {
  const { Toast, Layout, System } = ctx.services
  /** @type {Binding|undefined} */
  let current
  /** @type {Shown} */
  let shown = {}
  // Tabs shown earlier, which open again as they were while GitHub is asked for anything newer.
  /** @type {Map<string,{shown:Shown,at:number}>} */
  const kept = new Map()
  /** @type {{id:number,next:Shown,sent:boolean}[]} */
  let offers = []
  let offerId = 0
  let rendered = false
  let checking = false
  /** The page shows that the latest commits couldn't be loaded. */
  let failed = false
  /** A clone has the repository but couldn't be read, so GitHub's diff stands in for it. */
  let unread = false
  /** The clone is remembered from an earlier visit, so its folder may be gone. */
  let unverified = false
  /** Refresh was pressed while another check ran. */
  let again = false
  let compares = 0
  let checkedAt = 0
  let behind = 0
  let focused = true
  /** @type {TaskHandle|undefined} */
  let timer
  /** @param {Binding} b */
  function refOf(b) {
    const route = panelRoute(b.tab)
    if (route?.panel === "changes" && route.repo && route.number) return { repo: route.repo, number: route.number }
  }
  /** @param {Binding} b */
  const visible = (b) => current === b && Layout.PanelState(b.tab, b.sessionId) === "visible"
  /** @param {{repo:string,number:number}} ref @returns {Promise<Detail|undefined>} */
  async function details(ref) {
    try {
      const result = await data.rpc("githubPullRequest", ref)
      if (result.status === "ok" && result.pr && prKey(result.pr) === prKey(ref)) {
        seen?.(result.pr)
        return result.pr
      }
    } catch {
      // The caller keeps what it shows.
    }
  }
  /** Everything the diff needs, which GitHub answers several times faster than the full details.
   * @param {{repo:string,number:number}} ref @returns {Promise<Revision|undefined>} */
  async function revision(ref) {
    try {
      const { pr } = await data.rpc("githubPullRequestSummary", ref)
      if (pr?.headSha && prKey(pr) === prKey(ref)) return pr
    } catch {
      // The full details stand in for it.
    }
    return details(ref)
  }
  /** @param {Binding} b @param {Revision} pr @returns {Promise<Shown & {failed?:boolean}>} */
  async function resolve(b, pr) {
    const active = () => current === b
    try {
      const directory = await bestClone(data, b.directory, pr, shown.source?.directory, active)
      return { pr, source: directory ? await localSource(data.rpc, pr, directory, active) : undefined }
    } catch {
      return { pr, failed: true }
    }
  }
  /** @param {Binding} b @param {(shown:Shown)=>void} render */
  function ready(b, render) {
    reset()
    current = b
    const ref = refOf(b)
    if (!ref) return render({})
    const read = known?.(ref)
    /** @param {Shown & {failed?:boolean}} next @param {number} at */
    const show = (next, at) => {
      shown = { pr: next.pr, source: next.source }
      unread = !!next.failed
      rendered = true
      checkedAt = at
      render(shown)
      void compare(b)
      schedule(b)
      // The panel can have read something newer in the meantime.
      const latest = known?.(ref)
      if (System.Now() - at >= FOCUS_AGE_MS || (latest && latest.at > at && !samePr(shown.pr, latest.pr)))
        void check(b, { clones: true })
    }
    const before = kept.get(keyOf(b, ref))
    if (before) {
      unverified = true
      return show(before.shown, before.at)
    }
    void (async () => {
      let at = read?.at ?? System.Now()
      let pr = read?.pr ?? (await revision(ref))
      if (current !== b) return
      // Without a clone, GitHub's diff is still available. Without verified details it is read-only.
      let next = pr ? await resolve(b, pr) : {}
      if (current !== b) return
      if (read && next.failed) {
        // The PR may have moved since the panel read it.
        at = System.Now()
        pr = await revision(ref)
        if (current !== b) return
        if (pr && !samePr(read.pr, pr)) next = await resolve(b, pr)
        if (current !== b) return
      }
      show(next, at)
    })()
  }
  /** @param {Binding} b @param {{repo:string,number:number}} ref */
  const keyOf = (b, ref) => `${b.directory}\n${prKey(ref)}`
  /** Remembers the tab being left. */
  function keep() {
    const ref = current && refOf(current)
    if (!current || !ref || !rendered) return
    const key = keyOf(current, ref)
    kept.delete(key)
    if (!shown.pr || unread) return
    // Commits the page hasn't taken yet have to be offered again.
    kept.set(key, { shown, at: failed || offers.length ? -Infinity : checkedAt })
    if (kept.size > KEPT) kept.delete(kept.keys().next().value ?? "")
  }
  /** @param {Binding} b */
  function schedule(b) {
    timer = task.delay(CHECK_SECONDS, () => {
      timer = undefined
      if (current !== b) return
      // The PR panel may have just read the same PR beside this tab.
      if (focused && visible(b) && System.Now() - checkedAt >= FOCUS_AGE_MS) void check(b)
      schedule(b)
    })
  }
  /** Tells the page how many of the PR's commits its folder's own branch lacks. @param {Binding} b */
  async function compare(b) {
    const { source, pr } = shown
    if (!visible(b)) return
    const token = ++compares
    let count = 0
    // A fork can use the same branch name for something else.
    if (source && pr && !pr.fork) {
      try {
        const result = await data.rpc("gitCompare", { directory: source.directory, sha: source.headSha })
        if (result.branch === pr.branch) count = result.behind ?? 0
      } catch {
        return
      }
    }
    if (current !== b || token !== compares || count === behind) return
    if (send(b, { kind: "prBehind", behind: count })) behind = count
  }
  /** Offers wait here while another tab covers this one. @param {Binding} b */
  function deliver(b) {
    const offer = offers.at(-1)
    if (!offer || offer.sent || !visible(b)) return
    offer.sent = send(b, { kind: "prUpdate", id: offer.id, pr: pagePr(offer.next) })
  }
  /** @param {Binding} b @param {{force?:boolean,clones?:boolean}} [options] */
  async function check(b, { force = false, clones = force } = {}) {
    const ref = refOf(b)
    if (!ref || current !== b || !rendered) return
    if (checking) {
      again ||= force
      return
    }
    checking = true
    const pr = await details(ref)
    if (current !== b) return
    checkedAt = System.Now()
    const next = pr && (await prepare(b, pr, clones))
    if (current !== b) return
    checking = false
    if (again) {
      again = false
      void check(b, { force: true })
    }
    if (!pr) {
      if (force) Toast.Error(`Could not refresh #${ref.number} from GitHub. Try again.`)
      return
    }
    if (next?.failed) {
      // The diff on screen is still correct for its own commits, so it stays until the new ones can be read.
      failed = true
      if (visible(b)) send(b, { kind: "prFailed" })
      if (force) Toast.Error(`Could not load the new commits for #${ref.number}. Try again.`)
      return
    }
    failed = false
    if (next) offers = [...offers.slice(-3), { id: ++offerId, next, sent: false }]
    deliver(b)
    void compare(b)
  }
  /** What the page should move to, or nothing when it's up to date.
   * @param {Binding} b @param {Revision} pr @param {boolean} clones @returns {Promise<Shown & {failed?:boolean}|undefined>} */
  async function prepare(b, pr, clones) {
    const latest = offers.at(-1)?.next ?? shown
    if (samePr(latest.pr, pr) && !failed && !unread && !unverified && (latest.source || !clones)) return
    const next = await resolve(b, pr)
    if (current !== b) return
    unverified = false
    unread = !!next.failed
    if (next.failed && shown.source) return next
    if (samePr(latest.pr, pr) && latest.source?.directory === next.source?.directory && !failed) return
    return { pr, source: next.source }
  }
  function reset() {
    keep()
    current = undefined
    shown = {}
    offers = []
    rendered = checking = failed = unread = unverified = again = false
    behind = 0
    timer?.cancel()
    timer = undefined
  }
  ctx.FocusChanged.Connect((value) => {
    focused = value
    if (value && current) focus(current)
  })
  /** The tab came back on screen. @param {Binding} b */
  function focus(b) {
    if (!visible(b)) return
    deliver(b)
    if (System.Now() - checkedAt >= FOCUS_AGE_MS) void check(b, { clones: true })
    else void compare(b)
  }
  return {
    ready,
    focus,
    /** @param {Binding} b */
    refresh: (b) => check(b, { force: true }),
    /** The PR panel read this PR. Its read may have started before the latest one here, so a difference is only a
     * reason to check. @param {Detail} pr */
    observe(pr) {
      const ref = current && refOf(current)
      if (!current || !ref || prKey(ref) !== prKey(pr)) return
      if (!samePr((offers.at(-1)?.next ?? shown).pr, pr)) void check(current)
      else if (!failed && !unread) checkedAt = System.Now()
    },
    /** A review action found that the PR had moved. @param {Binding} b */
    moved: (b) => void check(b),
    /** Git changed in a folder. @param {string} directory */
    folderChanged(directory) {
      if (current && shown.source?.directory === directory) void compare(current)
    },
    /** The page now shows this offer. @param {Binding} b @param {unknown} id @returns {Shown|undefined} */
    accept(b, id) {
      const offer = current === b ? offers.find((item) => item.id === id) : undefined
      if (!offer) return
      shown = offer.next
      offers = offers.filter((item) => item.id > offer.id)
      void compare(b)
      return shown
    },
    reset,
  }
}
module.exports = { localSource, pagePr, sources, workingBase }
