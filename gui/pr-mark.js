const ui = require("@opencode/ui")
const { readiness } = require("./generated/pr-queue")
const { facts, dot, valid } = require("./pr-dashboard-model")

// A folder's mark sits in a card of its own, so it has no tooltip. `still` is for reduced motion.
/** @param {BranchPr} pr @param {string} unread @param {number} [size] @param {{folder?:boolean,still?:boolean}} [options] */
function prMark(pr, unread, size = 14, { folder = false, still = true } = {}) {
  const color = dot(pr, unread, folder)
  const help = folder ? undefined : [`${pr.repo} #${pr.number}`, pr.title, ...facts(pr, false, unread)].join(" · ")
  const loop = !still && readiness(pr, !!unread) === "running" ? "blink:1.4:0.35" : undefined
  return ui.box({ w: size, h: size, help }, [
    stateIcon(pr.state, size),
    ...(color ? [ui.box({ pin: { right: -2, bottom: -2 }, fill: color, w: 5, h: 5, radius: 3, loop }, [])] : []),
  ])
}
/** @param {BranchPr["state"]|"closed"} state @param {number} [size] */
function stateIcon(state, size = 14) {
  const suffix = state === "merged" || state === "closed" ? "-" + state : ""
  return ui.icon("opencode-worktree-sidebar:loom-pr" + suffix, {
    size,
    color:
      state === "merged"
        ? "#a371f7"
        : state === "closed"
          ? "status-danger"
          : state === "draft"
            ? "icon-weak"
            : "status-success",
  })
}
/** @param {WindowContext} ctx @param {(pr:BranchPr)=>void} open @param {(pr:BranchPr)=>void} github */
function createMarkMenu(ctx, open, github) {
  const { Menu, System } = ctx.services
  /** @param {BranchPr} pr @param {UiEvent|undefined} event @param {QueueItem["tickets"]} [tickets] @param {()=>boolean} [current] */
  return async function markMenu(pr, event, tickets = [], current = () => true) {
    if (!valid(pr)) return
    const choice = await Menu.OpenAsync({
      ...(event ? { x: event.x, y: event.y } : { anchorKey: "loom-popup-pr-search", align: "end" }),
      items: [
        { id: "open-pr", title: `Open PR #${pr.number}` },
        { id: "github", title: "Open on GitHub" },
        { id: "copy-pr", title: "Copy PR link" },
        ...(pr.branch ? [{ id: "copy-branch", title: "Copy branch name" }] : []),
        ...tickets.map((ticket, i) => ({ id: `ticket-${i}`, title: `Open ${ticket.id}` })),
      ],
    })
    if (!choice || !current()) return
    if (choice === "open-pr") open(pr)
    if (choice === "github") github(pr)
    if (choice === "copy-pr") System.CopyText(`https://github.com/${pr.repo}/pull/${pr.number}`)
    if (choice === "copy-branch") System.CopyText(pr.branch)
    if (choice.startsWith("ticket-")) {
      const ticket = tickets.at(Number(choice.slice(7)))
      if (ticket && /^https:\/\/linear\.app\/[\w-]+\/issue\/[\w-]+(?:\/[^\s\\]*)?$/i.test(ticket.url))
        System.OpenExternal(ticket.url)
    }
  }
}
module.exports = { prMark, stateIcon, createMarkMenu }
