const ui = require("@opencode/ui")
const { copyControl } = require("./pr-copy")
const { authorRow, commentRow } = require("./pr-author")
const { localFile } = require("./open-folder")
const { badgeOf } = require("./generated/reader-text")
const { threadWaitsForViewer } = require("./generated/threads")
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
// A thread can belong to a PR opened without checking it out. Do not open
// a same-named local file in a different repository.
/** @param {WindowContext} ctx @param {TreeData} data @param {string} repo */
function threadEditor(ctx, data, repo) {
  const { Sessions, Toast } = ctx.services
  const session = Sessions.Routed()
  const action = data.openIn.describe()
  if (session?.serverId !== "local" || !action?.files) return
  const { id, directory } = session
  const current = () => {
    const next = Sessions.Routed()
    return next?.serverId === "local" && next.id === id && next.directory === directory
  }
  /** @param {string} path */
  async function open(path) {
    if (!current()) return
    try {
      const { repos, remotes } = await data.rpc("githubFolderRepos", { directories: [directory] })
      if (!current()) return
      if (!(remotes?.[directory] ?? [repos[directory] || ""]).some((name) => name.toLowerCase() === repo.toLowerCase()))
        return Toast.Error("Open a checkout of this repository to open the file.")
      await data.openIn.open(directory, path, current)
    } catch {
      if (current()) Toast.Error("Could not verify the current checkout.")
    }
  }
  return (/** @type {string} */ thread, /** @type {string} */ path) =>
    ui.iconButton({
      key: "loom-thread-open-" + thread,
      label: action.label,
      help: action.label + " · " + path,
      icon: action.icon === "folder" ? "folder" : "opencode-worktree-sidebar:loom-open-in",
      size: "small",
      variant: "ghost-muted",
      onPress: () => void open(path),
    })
}
/** @param {WindowContext} ctx @param {TreeData} data @param {import("./pr-history").Detail} pr @param {History} history
 * @param {ReturnType<typeof import("./pr-reading").threadState>} view
 * @param {ReturnType<typeof import("./pr-markdown").markdownRenderer>} markdown @param {()=>void} change
 * @param {ReturnType<typeof import("./pr-conversations").conversations>} comments
 * @param {ReturnType<typeof import("./pr-comments").commentActions>} actions @param {(thread:import("../src/rpc/github-types").ReviewThread)=>void} reveal @param {number} width @returns {import("./pr-scroll").Row[]} */
function threads(ctx, data, pr, history, view, markdown, change, comments, actions, reveal, width) {
  const editor = threadEditor(ctx, data, pr.repo)
  const fresh = comments.fresh(pr)
  const { visible, counts, groups, toggle } = view.rows(pr)
  const open = visible.filter((t) => !t.resolved)
  const space = width - (open.length > 1 ? 153 : 0) - (fresh.size ? 130 : 0)
  const labels = /** @type {const} */ ([
    ["you", "Waiting for you"],
    ["others", "Waiting on others"],
    ["resolved", "Resolved"],
  ])
  const controls = () =>
    ui.row({ gap: 4, w: "full", wrap: true }, [
      ...labels.map(([id, label]) =>
        ui.row(
          {
            key: "loom-threads-" + id,
            role: "button",
            selected: groups.has(id),
            focusable: true,
            label: `${label} · ${counts[id]}`,
            help: `Show or hide ${label.toLowerCase()} threads`,
            align: "center",
            h: 22,
            gap: 5,
            radius: 6,
            px: 7,
            hover: "surface-hover",
            onPress: () => {
              toggle(id)
              change()
            },
          },
          [
            ...(id === "resolved"
              ? [ui.icon("check", { size: 12, color: "text-muted" })]
              : [ui.box({ w: 6, h: 6, radius: 3, fill: id === "you" ? "#4f94f4" : "icon-weak" }, [])]),
            ...(space < (id === "resolved" ? 421 : id === "others" ? 330 : 240)
              ? []
              : [ui.text(label, { size: 12, color: groups.has(id) ? "text-strong" : "text-muted" })]),
            ui.text(String(counts[id]), { size: 11, color: "text-muted", tabular: true }),
          ],
        ),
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
          ui.text(
            !counts.you && !counts.others && !groups.has("resolved")
              ? "No unresolved review threads."
              : groups.has("you") && !groups.has("others") && counts.others
                ? "Nothing is waiting for you."
                : "No threads match the filters above.",
            { size: 13 },
          ),
          ...(counts.others && !groups.has("others")
            ? [
                ui.button({
                  key: "loom-show-others",
                  size: "small",
                  text: `Show ${counts.others} waiting on others`,
                  onPress: () => {
                    toggle("others")
                    change()
                  },
                }),
              ]
            : []),
        ],
      },
    ]
  return [
    { id: "filters", render: () => [controls()] },
    ...visible.flatMap((t) => {
      const folded = view.folded.has(t.id)
      const location = `${t.path}:${t.startLine ? t.startLine + "–" : ""}${t.line}`
      const badge = badgeOf(t.path)
      const tag = t.resolved
        ? "Resolved"
        : t.outdated
          ? "Outdated"
          : !t.earlier && t.comments.length && t.comments.every((c) => fresh.has(c.url))
            ? "New thread"
            : threadWaitsForViewer(pr, t)
              ? "Waiting for you"
              : ""
      return [
        {
          id: t.id,
          path: t.path,
          render: () => [
            ui.row({ w: "full", gap: 6, minH: 34, align: "center", mt: 6, hoverGroup: true, hover: "surface-hover" }, [
              ui.box({ pin: { left: 0, right: 0, top: 0 }, h: 1, fill: "border-weak" }, []),
              ui.box({ pin: { left: 0, right: 0, bottom: 0 }, h: 1, fill: "border-weak" }, []),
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
              ui.text(badge.label, { size: 10, weight: "bold", mono: true, color: badge.color }),
              ui.frame(
                {
                  key: "loom-thread-diff-" + t.id,
                  label: "View diff",
                  help: `Open in Changes · ${location}`,
                  role: "button",
                  focusable: true,
                  direction: "row",
                  align: "center",
                  grow: 1,
                  minW: 0,
                  minH: 24,
                  hoverGroup: true,
                  onPress: () => reveal(t),
                },
                [
                  ui.text(location, {
                    size: 12,
                    mono: true,
                    grow: 1,
                    minW: 0,
                    truncate: true,
                    hoverGroupColor: "text-interactive",
                    weight: "semibold",
                  }),
                ],
              ),
              copyControl(
                ctx,
                "loom-thread-copy-" + t.id,
                "path",
                t.line && !t.outdated ? `${t.path}:${t.line}` : t.path,
              ),
              ...(editor && localFile(t.path) ? [editor(t.id, t.path)] : []),
              ...(tag
                ? [
                    ui.box({ radius: 4, px: 5, py: 2, fill: "surface-2" }, [
                      ui.text(tag, {
                        size: 10,
                        color: t.resolved ? "text-muted" : t.outdated ? "status-warning" : "text-interactive",
                      }),
                    ]),
                  ]
                : []),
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
              // The reply form follows the footer even when a refresh replaces the last comment.
              reply: i === t.comments.length - 1 ? "reply:" + t.id : undefined,
              render: (/** @type {boolean} */ virtual = false) => [
                commentRow(authorRow(ctx, c, fresh.has(c.url), [], virtual), [
                  markdown.body(c.body, pr.repo, t),
                  ...actions.actions(pr, c, t),
                  ...(i === 0 && t.earlier ? more(history, t.id, `Earlier replies · ${t.earlier.count}`) : []),
                ]),
                ...(i === t.comments.length - 1 ? [actions.footer(pr, t)] : []),
              ],
            }))),
      ]
    }),
  ]
}
module.exports = { threads, more }
