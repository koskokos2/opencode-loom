const ui = require("@opencode/ui")

/** What the Inbox can't show of the pull requests, so that an empty one isn't taken for a clear one. Without gh there
 * is nothing to miss.
 * @param {Pick<ReturnType<ReturnType<typeof import("./pr-data").createPrData>["snapshot"]>,"lists"|"listing"|"waiting"|"listError"|"listNotice">} records
 * @returns {{message:string,loading?:boolean,notice?:boolean}|undefined} */
function prStatus({ lists, listing, waiting, listError, listNotice }) {
  const problem = (listError || lists?.message || "").trim().split("\n")[0]
  if (lists?.status === "ok") {
    if (problem) return { message: problem }
    return listNotice ? { message: listNotice, notice: true } : undefined
  }
  if (listing || waiting) return { message: "Loading pull requests", loading: true }
  if (listError) return { message: problem }
  if (lists?.status === "logged-out") return { message: "Sign in to the GitHub CLI to list pull requests." }
  if (lists?.status === "missing") return
  if (lists || problem) return { message: problem || "Could not list pull requests" }
}

/** @param {{message:string,loading?:boolean,notice?:boolean}} status @param {boolean} reading @param {()=>void} retry
 * @param {ReturnType<typeof import("./busy-buttons").busyButtons>} buttons */
function prStatusRow({ message, loading, notice }, reading, retry, buttons) {
  return ui.row({ key: "loom-inbox-status", w: "full", minH: 28, align: "center", gap: 8, px: 10, py: 2 }, [
    ...(loading ? [ui.loader({ size: 10 })] : []),
    ui.text(message, { size: 13, color: "text-muted", truncate: true, grow: 1, minW: 0, help: message }),
    ...(loading || notice
      ? []
      : [
          buttons.button({
            key: "loom-inbox-retry",
            text: "Retry",
            size: "small",
            variant: "ghost",
            busy: reading,
            onPress: retry,
          }),
        ]),
  ])
}
module.exports = { prStatus, prStatusRow }
