const { branchPrOf } = require("./changes-branch")
const { panelRoute } = require("./panel-history")
const { markDiff } = require("./pr-revision")

/** @typedef {import("./changes-embed").Binding} Binding */
/** Counts a PR's commits as looked at once their full diff is drawn and its tab is on screen, and notes when that diff
 * couldn't be loaded. New commits that are only offered to the page haven't been read by it, so they don't count.
 * @param {WindowContext} ctx @param {Pick<TreeData,"prs"|"git">} data
 * @param {import("./changes-source").Known} known What the PR panel last read. */
function shownDiffs(ctx, data, known) {
  const { Layout, Sessions } = ctx.services
  /** @type {Binding|undefined} */
  let tab
  /** The PR's last commit when its diff tab last asked GitHub. */
  let newest = ""
  /** @type {{heads:string[],baseSha?:string,state:import("./pr-revision").DiffState}|undefined} */
  let diff
  /** Call whenever the tab may have come on screen. */
  function count() {
    if (!diff || !tab || Sessions.Routed()?.id !== tab.sessionId) return
    if (Layout.PanelState(tab.tab, tab.sessionId) !== "visible") return
    const { heads, baseSha, state } = diff
    if (tab.tab === "changes") {
      // The branch can be on other commits than its PR, or be compared with another base.
      const pr = branchPrOf(data, tab.directory)
      if (state === "shown" && pr?.headSha && heads.includes(pr.headSha) && baseSha && pr.baseSha === baseSha)
        markDiff(ctx, { number: pr.number, headSha: pr.headSha }, state)
      return
    }
    const number = panelRoute(tab.tab)?.number
    if (number) for (const headSha of heads) markDiff(ctx, { number, headSha }, state)
  }
  /** GitHub's own diff doesn't say which commit it was for until it arrives, but it's always the PR's latest. */
  function latest() {
    const route = tab && panelRoute(tab.tab)
    const read = route?.repo && route.number ? known({ repo: route.repo, number: route.number })?.pr.headSha : ""
    return [newest, read ?? ""].filter(Boolean)
  }
  /** @param {{head?:string,baseSha?:string,state:import("./pr-revision").DiffState}} next */
  function drew({ head, baseSha, state }) {
    diff = { heads: head ? [head] : latest(), baseSha, state }
    count()
  }
  return {
    count,
    drew,
    /** @param {Binding} binding */
    opened(binding) {
      if (tab?.tab !== binding.tab) newest = ""
      tab = binding
    },
    /** The diff tab read the PR. @param {{headSha?:string}} pr */
    heard: (pr) => void (newest = pr.headSha || newest),
    /** The page can't show the PR's latest commits, or anything at all. */
    failed: () => drew({ state: "failed" }),
    reset: () => void (diff = undefined),
  }
}
module.exports = { shownDiffs }
