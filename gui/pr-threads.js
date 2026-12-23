const ui = require("@opencode/ui")
const { copyControl } = require("./pr-copy")
const { authorRow, commentRow } = require("./pr-author")
const { band, notLoadedRows, pill, plural, rule, t: words, toolButton } = require("./pr-parts")
const { localFile } = require("./open-folder")
const { badgeOf, firstLine } = require("./generated/reader-text")
const { threadWaitsForViewer } = require("./generated/threads")
/** @typedef {ReturnType<typeof import("./pr-history").historyPages>} History */
/** @param {History} history @param {string} id @param {string} label */
function more(history, id, label) {
  const state = history.requests.get(id)
  const text = state?.error ? "Retry" : label
  const key = "loom-older-" + (id || "conversation")
  const spins = history.buttons.spins(key, !!state?.loading)
  return [
    ...(state?.error
      ? [ui.text(state.error, { size: 12, color: "status-danger", wrap: true, w: "full", px: 16, pt: 6 })]
      : []),
    ui.row(
      {
        key,
        role: "button",
        label: text,
        focusable: true,
        disabled: !!state?.loading,
        w: "full",
        py: 7,
        px: 16,
        gap: 6,
        align: "center",
        hover: "surface-hover",
        opacity: state?.loading ? 0.5 : undefined,
        onPress: () => void history.older(id),
      },
      [
        ...(id ? [rule("top")] : []),
        rule("bottom"),
        ...(spins ? [ui.loader({ size: 14 })] : []),
        ui.text(text, { size: 12, color: "#4f94f4" }),
      ],
    ),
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
      help: action.label,
      icon: action.icon === "folder" ? "folder" : "opencode-worktree-sidebar:loom-open-in",
      size: "small",
      variant: "ghost-muted",
      opacity: 0.45,
      onPress: () => void open(path),
    })
}
/** @typedef {"you"|"others"|"resolved"} Group */
const groupNames = /** @type {const} */ ([
  ["you", "Waiting for you"],
  ["others", "Waiting on others"],
  ["resolved", "Resolved"],
])
// A thread's path: the folder, muted, then the file name in bold.
/** @param {string} path */
function pathParts(path) {
  const slash = path.lastIndexOf("/")
  return [
    ...(slash < 0
      ? []
      : [
          ui.text(path.slice(0, slash + 1), {
            size: 12,
            mono: true,
            color: "text-muted",
            minW: 0,
            shrink: true,
            truncate: true,
          }),
        ]),
    ui.text(path.slice(slash + 1), {
      size: 12,
      mono: true,
      weight: "semibold",
      // Rune shrinks both texts together, so the name keeps its own width (12-point
      // mono is about 7.3 points a character) and only the folder truncates.
      minW: Math.min(220, (path.length - slash - 1) * 7.3 + 2),
      shrink: true,
      truncate: true,
      hoverGroupColor: "text-interactive",
    }),
  ]
}
// Actions become icons first, all together. Chips then drop their labels from the
// right, one at a time, until the bar fits. A width of 0 is unknown and keeps every label.
/** @param {number} width @param {{bulk:number,seen:number,rail:number}} tools */
function barFit(width, { bulk, seen, rail }) {
  // Widths with two-digit counts and the gap after each item, as Desktop lays them out.
  const widths = [138, 152, 107]
  const rest = 22 + 10 + rail * 28 + widths.reduce((sum, w) => sum + w, 0)
  const compact = !!width && rest + bulk * 88 + seen * 108 > width
  let need = rest + (compact ? (bulk + seen) * 28 : bulk * 88 + seen * 108)
  let labels = 3
  while (labels > 0 && width && need > width) need -= widths[--labels] - 47
  return { compact, labels }
}
/** @param {WindowContext} ctx @param {TreeData} data @param {import("./pr-history").Detail} pr @param {History} history
 * @param {ReturnType<typeof import("./pr-reading").threadState>} view
 * @param {ReturnType<typeof import("./pr-markdown").markdownRenderer>} markdown @param {()=>void} change
 * @param {ReturnType<typeof import("./pr-conversations").conversations>} comments
 * @param {ReturnType<typeof import("./pr-comments").commentActions>} actions @param {(thread:import("../src/rpc/github-types").ReviewThread)=>void} reveal
 * @param {{width:number,rail:(rows:import("./pr-scroll").Row[])=>UiNode[]}} layout
 * @returns {{bar?:UiNode,rows:import("./pr-scroll").Row[]}} */
function threads(ctx, data, pr, history, view, markdown, change, comments, actions, reveal, layout) {
  const editor = threadEditor(ctx, data, pr.repo)
  const fresh = comments.fresh(pr)
  const { visible, counts, groups, toggle } = view.rows(pr)
  const open = visible.filter((t) => !t.resolved)
  const bulk = (/** @type {boolean} */ compact) =>
    open.length > 1 ? actions.agent(pr, open, "all", "ghost", compact) : []
  const seen = (/** @type {boolean} */ compact) => [
    toolButton(compact, history.buttons, {
      key: "loom-threads-seen",
      icon: "opencode-worktree-sidebar:loom-seen",
      size: "small",
      variant: "ghost",
      text: words("pr.markSeen"),
      help: words("pr.newThreadComments"),
      onPress: () => {
        comments.seen(pr)
        change()
      },
    }),
  ]
  /** @param {UiNode[]} rail */
  const makeBar = (rail) => {
    const { compact, labels: labelled } = barFit(layout.width, {
      bulk: bulk(false).length,
      seen: fresh.size ? 1 : 0,
      rail: rail.length,
    })
    /** @param {Group} id @param {string} label @param {number} i */
    const chip = (id, label, i) => {
      const on = groups.has(id)
      const hint = words(`pr.filter.${id}Hint`)
      const named = i < labelled
      return ui.row(
        {
          key: "loom-threads-" + id,
          role: "button",
          focusable: true,
          label: `${label} · ${counts[id]}`,
          help: named ? hint : `${label}: ${hint}`,
          align: "center",
          h: 22,
          gap: 5,
          radius: 11,
          px: 8,
          shrink: false,
          border: on ? (id === "you" ? "#4f94f4b3" : id === "resolved" ? "#3fb950b3" : "border-strong") : "border-base",
          fill: on ? (id === "you" ? "#4f94f429" : id === "resolved" ? "#3fb95024" : "#80808017") : undefined,
          hover: "surface-hover",
          opacity: !on && !counts[id] ? 0.55 : undefined,
          onPress: () => {
            toggle(id)
            change()
          },
        },
        [
          id === "resolved"
            ? ui.text("✓", { size: 11, color: "status-success" })
            : id === "you"
              ? ui.box({ w: 7, h: 7, radius: 4, fill: "#4f94f4" }, [])
              : ui.box({ w: 7, h: 7, radius: 4, border: on ? "text-base" : "text-muted", borderWidth: 1.5 }, []),
          ...(named ? [ui.text(label, { size: 12, color: on ? "text-base" : "text-muted", noWrap: true })] : []),
          ui.text(String(counts[id]), { size: 12, color: on ? "text-base" : "text-muted", tabular: true }),
        ],
      )
    }
    const bar =
      pr.threads.length || fresh.size || rail.length
        ? ui.row({ w: "full", align: "center", gap: 2, pl: 12, pr: 10, py: 4, shrink: false, wrap: true }, [
            rule("bottom"),
            ui.row(
              { gap: 4, mr: 6, align: "center", shrink: false },
              groupNames.map(([id, label], i) => chip(id, label, i)),
            ),
            ...bulk(compact),
            ...(fresh.size ? seen(compact) : []),
            ui.box({ grow: 1 }, []),
            ...rail,
          ])
        : undefined
    return bar
  }
  const partial = notLoadedRows(pr, "threads")
  if (!visible.length) {
    const nothing = groups.has("you") && !groups.has("others") && counts.others
    const message =
      !counts.you && !counts.others && !groups.has("resolved") && !partial.length
        ? words("pr.allResolved")
        : nothing
          ? words("pr.nothingForYou")
          : words("pr.noMatchingThreads")
    return {
      bar: makeBar(pr.threads.length ? layout.rail([]) : []),
      rows: [
        ...partial,
        {
          id: "empty",
          render: () => [
            ui.rich(
              [
                { text: message },
                ...(nothing
                  ? [
                      { text: " " },
                      {
                        text: plural("pr.showWaitingOnOthers", counts.others),
                        href: "others",
                        color: /** @type {Color} */ ("#4f94f4"),
                      },
                    ]
                  : []),
              ],
              {
                key: "loom-threads-empty",
                size: 13,
                color: "text-muted",
                w: "full",
                pad: 16,
                wrap: true,
                onLink: () => {
                  toggle("others")
                  change()
                },
              },
            ),
          ],
        },
      ],
    }
  }
  const rows = visible.flatMap((t, index) => {
    const folded = view.folded(t)
    const badge = badgeOf(t.path)
    const brandNew = !t.resolved && !t.earlier && t.comments.length && t.comments.every((c) => fresh.has(c.url))
    const tags = [
      ...(brandNew ? [pill("New thread", "new")] : []),
      ...(!t.resolved && threadWaitsForViewer(pr, t)
        ? [pill(words("pr.yourTurn"), "new", words("pr.yourTurnHint"))]
        : []),
      ...(t.outdated ? [pill("Outdated", "outdated")] : []),
      ...(t.resolved ? [pill("Resolved", "resolved")] : []),
    ]
    const first = /** @type {typeof t.comments[number] | undefined} */ (t.comments[0])
    const dim = t.resolved ? 0.68 : undefined
    const toggleFold = () => {
      const folding = !view.folded(t)
      view.fold(t)
      view.file.path = t.path
      if (folding) comments.read(pr, t.comments)
      change()
    }
    /** @type {import("./pr-scroll").Row[]} */
    const items = [
      {
        id: t.id,
        path: t.path,
        render: () => [
          ...(index ? [band()] : []),
          ui.row(
            {
              w: "full",
              gap: 6,
              h: 34,
              pl: 12,
              pr: 10,
              align: "center",
              role: "button",
              label: t.path,
              onPress: toggleFold,
              hoverGroup: true,
              hover: "#80808008",
              opacity: dim,
            },
            [
              ...(folded ? [] : [rule("bottom")]),
              ...(brandNew ? [ui.box({ pin: { left: 0, top: 0, bottom: 0 }, w: 2, fill: "#3b6fd1" }, [])] : []),
              ui.box(
                {
                  key: "loom-fold-" + t.id,
                  role: "button",
                  focusable: true,
                  label: folded ? "Expand" : "Collapse",
                  w: 18,
                  h: 18,
                  radius: 4,
                  center: true,
                  shrink: false,
                  hover: "surface-hover",
                  onPress: toggleFold,
                },
                [ui.icon(folded ? "chevron-right" : "chevron-down", { size: 16, color: "text-base", opacity: 0.6 })],
              ),
              ui.text(badge.label, {
                size: 10,
                weight: "bold",
                mono: true,
                tracking: -0.2,
                color: badge.color,
                shrink: false,
              }),
              ui.frame(
                {
                  key: "loom-thread-diff-" + t.id,
                  label: "View diff",
                  help: words("pr.openInChanges", { path: t.path }),
                  role: "button",
                  focusable: true,
                  direction: "row",
                  align: "center",
                  shrink: true,
                  minW: 0,
                  minH: 24,
                  hoverGroup: true,
                  onPress: () => {
                    view.file.path = t.path
                    reveal(t)
                  },
                },
                pathParts(t.path),
              ),
              ui.row({ align: "center", gap: 6, shrink: false }, [
                copyControl(
                  ctx,
                  "loom-thread-copy-" + t.id,
                  "path",
                  t.line && !t.outdated ? `${t.path}:${t.line}` : t.path,
                ),
                ...(editor && localFile(t.path) ? [editor(t.id, t.path)] : []),
              ]),
              ...tags,
              ...(folded && first
                ? [
                    ui.text(
                      `@${first.author} · ${plural("pr.commentsCount", t.comments.length + (t.earlier?.count ?? 0))}`,
                      {
                        size: 11.5,
                        color: "text-faint",
                        minW: 0,
                        shrink: true,
                        truncate: true,
                      },
                    ),
                    ui.text(firstLine(first.body), { size: 12, color: "text-weak", grow: 1, minW: 0, truncate: true }),
                  ]
                : [ui.box({ grow: 1 }, [])]),
            ],
          ),
          ...(folded ? [] : [ui.col({ w: "full", opacity: dim }, markdown.hunk(t))]),
        ],
      },
    ]
    if (folded) return items
    t.comments.forEach((c, i) => {
      const editing = actions.editing(c, t)
      items.push({
        id: t.id + ":" + c.id,
        render: () => [
          commentRow(
            authorRow(ctx, c, {
              author: c.author === pr.author,
              fresh: fresh.has(c.url) && !t.resolved,
              opened: () => {
                comments.read(pr, [c])
                change()
              },
              tools: actions.tools(pr, c, t),
            }),
            editing
              ? []
              : [
                  markdown.body(c.body, pr.repo, {
                    thread: t,
                    key: c.id,
                    bot: c.isBot,
                    commit: actions.suggestions(pr, t, c),
                    task: actions.task(pr, c, !!c.canEdit),
                  }),
                ],
            {
              pl: 16,
              pr: 16,
              pt: 10,
              pb: editing ? 4 : 9,
              inset: 28,
              divider: i > 0 && !(i === 1 && t.earlier) ? { left: 44, right: 16 } : undefined,
              accent: fresh.has(c.url) && !t.resolved ? "#3b6fd1" : undefined,
              opacity: dim,
            },
          ),
          ...(i === 0 && t.earlier ? more(history, t.id, plural("pr.loadEarlierReplies", t.earlier.count)) : []),
        ],
      })
    })
    // The reply form opens above the footer, even when a refresh replaces the last comment.
    items.push({
      id: t.id + ":footer",
      reply: "reply:" + t.id,
      render: () => [actions.footer(pr, t, () => comments.read(pr, t.comments))],
    })
    return items
  })
  return { bar: makeBar(layout.rail(rows)), rows: [...partial, ...rows] }
}
module.exports = { threads, more, barFit }
