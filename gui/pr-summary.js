const ui = require("@opencode/ui")
const { titleRow, metaRows } = require("./pr-header")
const { rule } = require("./pr-parts")
const { panelState, statusLine } = require("./panel-state")
const { prKey } = require("./generated/pr-queue")

/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {NonNullable<RpcResults["githubPullRequestSummary"]["pr"]>} Summary */

/** The summary in the shape the header draws, claiming nothing about reviews, checks or merging. @param {Summary} summary @returns {Detail} */
const headerOf = (summary) => ({
  ...summary,
  id: "",
  files: 0,
  localBranch: summary.branch,
  review: "",
  mergeable: "",
  mergeState: "",
  viewerIsAuthor: false,
  viewerReview: "",
  headSha: "",
  checks: "",
  checkItems: [],
  reviewers: [],
  conversation: [],
  threads: [],
})
/** Reads the header's own fields, which arrive well before the rest of a PR that isn't on screen yet.
 * @param {Rpc} rpc @param {{repo:string,number:number}} ref @param {{pr?:Detail,summary?:Summary,summaryAt?:number}} page @param {WindowContext["services"]["System"]} system @param {()=>void} change */
async function readSummary(rpc, { repo, number }, page, system, change) {
  try {
    const { pr } = await rpc("githubPullRequestSummary", { repo, number })
    if (!pr || page.pr || prKey(pr) !== prKey({ repo, number })) return
    page.summary = pr
    page.summaryAt = system.Now()
    change()
  } catch {
    // The full details report what went wrong.
  }
}
/** A PR's header while the rest of it loads. Where it says so, there's no second spinner in place of Refresh.
 * @param {WindowContext} ctx @param {Summary} summary @param {string} prefix
 * @param {{width:number,full:boolean,tools:UiNode[],tab:string,openDiff:()=>void,
 * markdown:ReturnType<typeof import("./pr-markdown").markdownRenderer>}} options */
function summaryView(ctx, summary, prefix, { width, full, tools, tab, openDiff, markdown }) {
  const pr = headerOf(summary)
  const narrow = width <= 420 && !full
  const message = "Loading reviews and checks"
  const body = tab === "Description" ? markdown.description(pr.description, pr.repo).flatMap((row) => row.render()) : []
  return [
    ui.col({ w: "full", pl: 16, pr: 16, pt: 14, pb: 12, gap: 8, shrink: false }, [
      rule("bottom"),
      titleRow(ctx, pr, prefix, { narrow, inline: width > 1500 }, { loading: false, tools }),
      metaRows(ctx, pr, prefix, { width, full, openDiff, update: () => {}, updating: false, actions: [] }),
    ]),
    ...(body.length
      ? [
          // In the tabs' place, and as tall. Its columns are the title's.
          ui.col({ w: "full", shrink: false }, [
            rule("bottom"),
            statusLine(message, { key: prefix + "loading", px: 16, slot: 16, gap: 8, h: 34 }),
          ]),
          ui.frame({ key: prefix + "summary", w: "full", grow: 1, minH: 0, scrollY: true, pb: 28 }, body),
        ]
      : [panelState(message, { key: prefix + "loading", busy: true })]),
  ]
}
module.exports = { readSummary, summaryView }
