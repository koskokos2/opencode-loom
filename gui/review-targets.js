const ui = require("@opencode/ui")
/** @typedef {import("./review-checkout").Choice} Choice */
/** The key of a choice's button. @param {GitState|undefined} confirmation @param {Choice} choice @param {GitState} [state] */
const choiceKey = (confirmation, choice, state) =>
  confirmation ? "loom-review-confirm" : "loom-review-" + choice + (state ? "-" + state.directory : "")
/** @param {import("./review-checkout").Review} review @param {GitState|undefined} confirmation
 * @param {string|undefined} running The key of the choice being carried out. @param {(choice:Choice,state?:GitState)=>Promise<void>} pick
 * @param {ReturnType<typeof import("./scroll-fades").scrollFades>} targets @param {boolean} inSession
 * @param {ReturnType<typeof import("./busy-buttons").busyButtons>} buttons */
function reviewTargets(review, confirmation, running, pick, targets, inSession, buttons) {
  const { pr, folders } = review
  const holder = folders.find((state) => state.branch === pr.localBranch)
  const canCheckout = pr.state === "OPEN" && !!pr.headSha && !!pr.localBranch
  /** @param {string} text */
  const line = (text) => ui.text(text, { size: 13, color: "text-muted", w: "full", wrap: true })
  /** @param {string} text @param {Choice} choice @param {GitState} [state] */
  const button = (text, choice, state) => {
    const key = choiceKey(confirmation, choice, state)
    return buttons.button({
      key,
      text,
      size: "small",
      busy: running === key,
      disabled: !!running,
      variant: choice === "stash" ? "danger" : "neutral",
      onPress: () => void pick(choice, state),
    })
  }
  const children = [
    ui.text(`${pr.repo} #${pr.number} · ${pr.title}`, { weight: "semibold", size: 15, wrap: true, w: "full" }),
    line(`${pr.state} · ${pr.localBranch} → ${pr.base} · ${pr.headSha.slice(0, 8)}`),
  ]
  if (confirmation) {
    const state = confirmation
    children.push(
      line(state.directory),
      line(`Current: ${state.branch || "Detached HEAD"} · ${state.head?.slice(0, 8) || "No commits"}`),
      line(
        `Move local changes in ${state.changes} files, including untracked files, to a stash before switching branches. Restore the backup later from Git activity.`,
      ),
      button("Back up and check out", "stash", state),
    )
  } else if (!folders.length) {
    children.push(
      line(
        inSession
          ? "No matching local checkout. Read the PR in this session without changing any files."
          : "No matching local checkout. Read the PR on GitHub.",
      ),
      button(inSession ? "Open in this session" : "Open on GitHub", "preview"),
    )
  } else {
    children.push(line("Choose No checkout to open a new session and leave the folder unchanged."))
    for (const state of folders) {
      const keep = state === holder
      const stale = keep && state.head !== pr.headSha
      // A fork's branch has no counts until its new commits are local. The checkout only fast-forwards either way.
      const unshared = state.ahead ?? (state.tracking ? 0 : 1)
      const canUpdate = stale && canCheckout && !state.changes && !unshared
      children.push(
        ui.col({ w: "full", gap: 6, pad: 10, fill: "surface-1", radius: 7 }, [
          ui.text(state.directory.split(/[\\/]/).at(-1) || state.directory, {
            w: "full",
            size: 14,
            weight: "medium",
            truncate: true,
            help: state.directory,
          }),
          ui.text(state.directory, { w: "full", size: 12, color: "text-muted", truncate: true, help: state.directory }),
          line(
            [
              state.branch || "Detached HEAD",
              state.changes ? `${state.changes} changed` : "Clean",
              stale ? "Local HEAD differs from the PR" : "",
            ]
              .filter(Boolean)
              .join(" · "),
          ),
          ui.row({ gap: 5, w: "full", wrap: true }, [
            ...(canUpdate ? [button("Update and review", "update", state)] : []),
            ...(keep ? [button("Use existing checkout", "reuse", state)] : []),
            button("No checkout", "preview", state),
            ...(!holder && canCheckout
              ? [
                  button("New worktree", "new", state),
                  state.changes
                    ? button("Back up and check out", "stash", state)
                    : button("Check out here", "checkout", state),
                ]
              : []),
          ]),
        ]),
      )
    }
  }
  return targets.frame({ key: "loom-review-targets", w: "full", grow: 1, minH: 0, gap: 10, scrollY: true }, children)
}
module.exports = { choiceKey, reviewTargets }
