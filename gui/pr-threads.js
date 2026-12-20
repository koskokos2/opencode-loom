const ui = require("@opencode/ui")
const { copyControl } = require("./pr-copy")
/** @typedef {ReturnType<typeof import("./pr-history").historyPages>} History */
/** @param {History} history @param {string} id @param {string} label */
function more(history, id, label) {
  const state = history.requests.get(id)
  return [
    ...(state?.error ? [ui.text(state.error, { size: 12, color: "status-danger", wrap: true, w: "full" })] : []),
    ui.button({
      key: "loom-older-" + (id || "conversation"),
      text: state?.loading ? "Loading…" : state?.error ? "Retry" : label,
      size: "small",
      disabled: !!state?.loading,
      onPress: () => void history.older(id),
    }),
  ]
}
/** @param {WindowContext} ctx @param {import("./pr-history").Detail} pr @param {History} history
 * @param {ReturnType<typeof import("./pr-reading").threadState>} view
 * @param {ReturnType<typeof import("./pr-markdown").markdownRenderer>} markdown @param {()=>void} change
 * @param {ReturnType<typeof import("./pr-conversations").conversations>} comments
 * @param {ReturnType<typeof import("./pr-comments").commentActions>} actions @param {(thread:import("../src/rpc/github-types").ReviewThread)=>void} reveal @returns {import("./pr-scroll").Row[]} */
function threads(ctx, pr, history, view, markdown, change, comments, actions, reveal) {
  const fresh = comments.fresh(pr)
  const { visible, counts, groups, toggle } = view.rows(pr)
  const open = visible.filter((t) => !t.resolved)
  const labels = /** @type {const} */ ([
    ["you", "Waiting for you"],
    ["others", "Waiting on others"],
    ["resolved", "Resolved"],
  ])
  const controls = () =>
    ui.row({ gap: 4, w: "full", wrap: true }, [
      ...labels.map(([id, label]) =>
        ui.button({
          key: "loom-threads-" + id,
          text: `${label} · ${counts[id]}`,
          size: "small",
          pressed: groups.has(id),
          variant: groups.has(id) ? "neutral" : "ghost-muted",
          onPress: () => {
            toggle(id)
            change()
          },
        }),
      ),
      ...(open.length > 1 ? actions.agent(pr, open, "all") : []),
      ...(fresh.size
        ? [
            ui.button({
              key: "loom-threads-seen",
              icon: "check",
              size: "small",
              text: `Mark seen · ${fresh.size}`,
              onPress: () => {
                comments.seen(pr)
                change()
              },
            }),
          ]
        : []),
    ])
  if (!visible.length)
    return [
      {
        id: "filters",
        render: () => [
          controls(),
          ui.text(pr.threads.length ? "No threads match these filters." : "No review threads", { size: 13 }),
        ],
      },
    ]
  return [
    { id: "filters", render: () => [controls()] },
    ...visible.flatMap((t) => {
      const folded = view.folded.has(t.id)
      const location = `${t.path}:${t.startLine ? t.startLine + "–" : ""}${t.line}`
      return [
        {
          id: t.id,
          path: t.path,
          render: () => [
            ui.row({ w: "full", gap: 5, align: "center", mt: 6, hoverGroup: true }, [
              ui.iconButton({
                key: "loom-fold-" + t.id,
                label: folded ? "Expand" : "Collapse",
                icon: folded ? "chevron-right" : "chevron-down",
                size: "small",
                variant: "ghost-muted",
                onPress: () => {
                  if (!view.folded.delete(t.id)) view.folded.add(t.id)
                  change()
                },
              }),
              ui.text(location + (t.outdated ? " · Outdated" : "") + (t.resolved ? " · Resolved" : ""), {
                size: 13,
                grow: 1,
                minW: 0,
                wrap: true,
                weight: "semibold",
              }),
              copyControl(
                ctx,
                "loom-thread-copy-" + t.id,
                "path",
                t.line && !t.outdated ? `${t.path}:${t.line}` : t.path,
              ),
              ui.button({
                key: "loom-thread-diff-" + t.id,
                text: "View diff",
                size: "small",
                variant: "ghost-muted",
                onPress: () => reveal(t),
              }),
            ]),
            ...(folded
              ? [
                  ui.text(t.comments[0]?.body.split("\n")[0] || "", {
                    size: 12,
                    color: "text-muted",
                    w: "full",
                    truncate: true,
                  }),
                ]
              : markdown.hunk(t)),
          ],
        },
        ...(folded
          ? []
          : t.comments.map((c, i) => ({
              id: t.id + ":" + c.id,
              render: () => [
                ui.text("@" + c.author + (c.pending ? " · Pending" : "") + (fresh.has(c.url) ? " · New" : ""), {
                  size: 13,
                  weight: "medium",
                }),
                markdown.body(c.body, pr.repo, t),
                ...actions.actions(pr, c, t),
                ...(i === 0 && t.earlier ? more(history, t.id, `Earlier replies · ${t.earlier.count}`) : []),
                ...(i === t.comments.length - 1 ? [actions.footer(pr, t)] : []),
              ],
            }))),
      ]
    }),
  ]
}
module.exports = { threads, more }
