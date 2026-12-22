const { createPrData } = require("./pr-data")
const { installLinear } = require("./linear")
const { installReader } = require("./pr-reader")
const { installDashboard } = require("./pr-dashboard")
const { createPrPicker } = require("./picker-prs")
const { threadWaitsForViewer } = require("./generated/threads")

// Only the records and the reader are shared. The Sessions popup and the
// queue own their own search, selection and visibility lifetimes.
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./panels").installPanels>} panels @param {ReturnType<typeof import("./review-picker").installReview>} review
 * @param {ReturnType<typeof import("./git-actions").installGit>} git */
function installPrs(ctx, data, panels, review, git) {
  /** @returns {boolean} */
  const watching = () => picker.watching() || dashboard.watching()
  const records = createPrData(ctx, data, watching)
  const account = installLinear(ctx, data.rpc, records)
  const reader = installReader(ctx, data, panels, review, git, records.merges, () => {
    void records.readLists(true)
    if (records.enabled.Get().shown && watching()) void records.readSprint(true)
  })
  // The sidebar and the lists show what the panel just read, ahead of their own refresh.
  reader.onRead((pr) => {
    const waiting = pr.threads.filter((thread) => threadWaitsForViewer(pr, thread)).length
    data.applyPr(pr, waiting)
    records.apply(pr, waiting)
  })
  const dashboard = installDashboard(ctx, data, panels, records, account, reader)
  const picker = createPrPicker(ctx, data, records, reader, dashboard.carry, () => {
    panels.exit()
    account()
  })
  return { records, reader, picker }
}
module.exports = { installPrs }
