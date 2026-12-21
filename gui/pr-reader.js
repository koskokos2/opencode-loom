const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { prKey } = require("./generated/pr-queue")
const { panelRoute, diffInstance } = require("./panel-history")
const { valid, instance } = require("./pr-dashboard-model")
const { conversations, conversationRows } = require("./pr-conversations")
const { historyPages } = require("./pr-history")
const { readingViews } = require("./pr-reading")
const { discussionWindows } = require("./pr-window")
const { sectionTabs } = require("./pr-tabs")
const { checkRows } = require("./pr-checks")
const { threads } = require("./pr-threads")
const { reviewerRows } = require("./pr-reviewers")
const { byline } = require("./pr-author")
const { markdownRenderer } = require("./pr-markdown")
const { commentActions } = require("./pr-comments")
const { writeDialog } = require("./pr-write-dialog")
const { handoff } = require("./pr-handoff")
const { decisions } = require("./pr-decisions")
const { reviewFiles } = require("./pr-files")
const { stateIcon, createMarkMenu } = require("./pr-mark")
const { copyControl } = require("./pr-copy")

// Only the panel render can draw images. Keep the PR header and commenter
// avatars there, and let Rune build deferred rows for text-only sections.
/** @param {WindowContext} ctx */
function discussionList(ctx) {
  const readingList = scrollFades(ctx)
  const windowed = discussionWindows(ctx)
  /** @param {import("./pr-scroll").Row[]} rows @param {string} key @param {string} version @param {string} tab
   * @param {import("./pr-scroll").Position} position @param {boolean} virtual */
  return (rows, key, version, tab, position, virtual) => {
    const measured =
      virtual && (tab === "Conversation" || tab === "Threads") ? windowed(key, rows, position) : undefined
    // An explicit file jump can replace the entire mounted range. Drop
    // the old scroll offset before Rune reveals the new target.
    const owner = measured && position.jump ? `${key}:jump:${position.jump}` : key
    return readingList.frame(
      {
        key: owner,
        w: "full",
        grow: 1,
        minH: 0,
        scrollY: true,
        gap: 8,
        onScroll: measured?.onScroll ?? position.onScroll,
      },
      [
        ui.col({ w: "full", gap: 4 }, [...rows[0].render(), measured?.header]),
        ...(measured?.content ?? discussionRows(rows, key, version, tab, position, virtual)),
      ],
    )
  }
}
/** @param {import("./pr-scroll").Row[]} rows @param {string} key @param {string} version @param {string} tab
 * @param {import("./pr-scroll").Position} position @param {boolean} virtual */
function discussionRows(rows, key, version, tab, position, virtual) {
  const render = (/** @type {number} */ i) =>
    ui.col({ w: "full", gap: 8, px: tab === "Description" ? 6 : 0 }, rows[i + 1].render())
  if (!virtual)
    return rows.slice(1).map((r, i) => {
      if (!r.id.startsWith("editor:")) return render(i)
      // Rune only exposes scroll-to-index on a list. Reveal the bottom of
      // the form without placing the keyboard editor in a virtual row.
      return ui.col({ w: "full" }, [
        render(i),
        ui.virtualList({
          key: key + ":" + r.id,
          scrollY: false,
          w: "full",
          count: 1,
          estimatedRowHeight: 1,
          version,
          renderRow: () => ui.box({ h: 1 }, []),
          scrollToIndex: 0,
        }),
      ])
    })
  return [
    ui.virtualList({
      key: key + ":discussion",
      scrollY: false,
      w: "full",
      gap: 8,
      count: rows.length - 1,
      estimatedRowHeight: 90,
      version,
      rowKey: (i) => key + ":" + rows[i + 1].id,
      renderRow: render,
      scrollToIndex: position.scrollToIndex > 0 ? position.scrollToIndex - 1 : undefined,
      onVisibleRows: (event) => position.onVisibleRows({ ...event, last: (event.last ?? 0) + 1 }),
    }),
  ]
}

/** @param {WindowContext} ctx @param {Detail} pr @param {string} prefix @param {boolean} narrow */
function titleRow(ctx, pr, prefix, narrow) {
  return ui.row({ w: "full", pl: 6, gap: 8, align: "center", hoverGroup: true }, [
    stateIcon(pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.draft ? "draft" : "open", 16),
    ui.text(pr.title, {
      key: prefix + "title",
      size: narrow ? 14 : 14.5,
      maxLines: narrow ? 3 : undefined,
      help: pr.title,
      weight: "semibold",
      wrap: true,
      grow: 1,
      minW: 0,
      color: "text-strong",
    }),
    copyControl(ctx, prefix + "copy-link", "link", pr.url),
  ])
}

/** @param {WindowContext} ctx @param {Detail} pr @param {string} prefix @param {()=>void} onPress */
function branchRow(ctx, pr, prefix, onPress) {
  return ui.row({ gap: 8, pl: 30, align: "center", w: "full" }, [
    ui.frame(
      {
        key: prefix + "copy-branch",
        role: "button",
        direction: "row",
        align: "center",
        h: 24,
        focusable: true,
        minW: 0,
        grow: 1,
        radius: 4,
        label: "Copy branch name",
        help: `Copy branch name · ${pr.branch}`,
        hover: "surface-hover",
        onPress: () => {
          ctx.services.System.CopyText(pr.branch)
          ctx.services.Toast.Show({ title: "Copied branch" })
        },
      },
      [
        ui.text(`${pr.branch} → ${pr.base}`, {
          key: prefix + "branch",
          size: 11.5,
          mono: true,
          grow: 1,
          minW: 0,
          truncate: true,
          color: "text-muted",
          help: `${pr.branch} → ${pr.base} · ${pr.headSha}`,
        }),
      ],
    ),
    ui.text(`+${pr.additions}`, { color: "status-success", size: 12 }),
    ui.text(`−${pr.deletions}`, { color: "status-danger", size: 12 }),
    ui.button({
      key: prefix + "files",
      text: `${pr.files} ${pr.files === 1 ? "file" : "files"}`,
      size: "small",
      variant: "ghost-muted",
      onPress,
    }),
  ])
}
/** @typedef {import("./pr-dashboard-model").Ref} Ref */
/** @typedef {NonNullable<RpcResults["githubPullRequest"]["pr"]>} Detail */
/** @typedef {{loading:boolean,at:number,error:string,pr?:Detail,history:ReturnType<typeof historyPages>}} Page */
/** @param {string} key @param {Map<string,Page>} pages @param {Rpc} rpc @param {(pr:Detail)=>void} notify */
function createPage(key, pages, rpc, notify) {
  /** @type {Page} */
  const page = {
    loading: false,
    at: 0,
    error: "",
    history: historyPages(
      rpc,
      () => pages.get(key) === page && !!page.pr,
      (pr) => {
        page.pr = pr
        notify(pr)
      },
    ),
  }
  return page
}
/** @param {string} id */
function identity(id) {
  const route = panelRoute(id)
  if (route?.panel === "pr" && route.repo && route.number) return { repo: route.repo, number: route.number }
}
/** @param {string} id */
function reviewTab(id) {
  const route = panelRoute(id)
  if (!route?.number || !route.repo) return []
  const title =
    route.panel === "changes"
      ? `#${route.number} changes · ${route.repo}`
      : `#${route.number} ${route.repo.split("/")[1]}`
  return [{ instance: id, title }]
}
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./panels").installPanels>} panels @param {ReturnType<typeof import("./review-picker").installReview>} review @param {import("./pr-decisions").Tracker} merges @param {()=>void} refreshLists */
function installReader(ctx, data, panels, review, merges, refreshLists) {
  const { Layout, Sessions, System, Server, Dialog } = ctx.services
  const changed = ctx.CreateSignal()
  data.openIn.changed.Connect(() => changed.Fire())
  const comments = conversations(ctx, data.invalidate)
  /** @type {Map<string,Page>} */
  const pages = new Map()
  const viewOf = readingViews(ctx)
  const files = reviewFiles(ctx)
  const discussion = discussionList(ctx)
  /** @type {TaskHandle|undefined} */
  let timer
  let disposed = false
  /** @param {Ref} pr */
  function afterWrite(pr) {
    if (disposed) return
    pages.delete(prKey(pr))
    void load(pr, true)
    // A checked-out branch takes precedence over the list result in Inbox.
    // Both can still contain the thread state from before this write.
    data.refreshBranches()
    refreshLists()
    data.invalidate()
  }
  let preview = ""
  const write = writeDialog(ctx, data.rpc, panels.exit, afterWrite, (pr) => {
    const session = Sessions.Routed()?.id
    return (
      !!session &&
      (Layout.PanelState(instance(pr), session) === "visible" ||
        (preview === prKey(pr) && Layout.PanelState("prs", session) === "visible"))
    )
  })
  const actions = commentActions(data.rpc, write.open, handoff(ctx, data, panels.exit))
  const reviews = decisions(ctx, data.rpc, write.open, merges)
  /** @param {Ref} ref @param {boolean} [force] */
  async function load(ref, force = false) {
    if (disposed || !valid(ref)) return
    const key = prKey(ref)
    const old = pages.get(key)
    if (old && (old.loading || (!force && System.Now() - old.at < 30000))) return
    const page =
      old ||
      createPage(key, pages, data.rpc, (pr) => {
        comments.observed(pr)
        changed.Fire()
      })
    page.loading = true
    page.error = ""
    pages.delete(key)
    pages.set(key, page)
    if (pages.size > 20) pages.delete(pages.keys().next().value || "")
    changed.Fire()
    try {
      const result = await data.rpc("githubPullRequest", { repo: ref.repo, number: ref.number })
      if (pages.get(key) !== page) return
      if (result.status === "ok" && result.pr && prKey(result.pr) === key) {
        page.pr = page.history.refresh(result.pr)
        comments.observed(page.pr)
        merges.observe(page.pr)
      } else {
        if (result.status === "logged-out" || result.status === "missing") {
          page.pr = undefined
          page.history.clear()
        }
        page.error =
          result.status === "logged-out"
            ? "Sign in to the GitHub CLI."
            : result.status === "missing"
              ? "Install the GitHub CLI."
              : result.message || "Could not read this pull request."
      }
    } catch {
      page.error = "Could not reach GitHub through the Loom server."
    } finally {
      if (pages.get(key) === page) {
        page.at = System.Now()
        page.loading = false
        changed.Fire()
      }
    }
  }
  /** @param {Ref} ref */
  function open(ref) {
    if (!valid(ref)) return
    if (Sessions.Routed()?.serverId !== "local") return github(ref)
    if (Dialog.IsOpen("switcher") || Dialog.IsOpen("since")) Dialog.Close()
    panels.exit()
    Layout.OpenPanel("pr", { instance: instance(ref) })
  }
  /** @param {Ref} ref */
  function github(ref) {
    if (valid(ref)) System.OpenExternal(`https://github.com/${ref.repo}/pull/${ref.number}`)
  }
  const markdown = markdownRenderer(System, ctx, panels.exit)
  /** @param {Detail} pr @param {ReturnType<typeof viewOf>} view @param {Page["history"]} history @param {number} width @returns {import("./pr-scroll").Row[]} */
  function body(pr, view, history, width) {
    const { tab } = view
    if (tab === "Checks") return checkRows(ctx, pr, view.checks, () => changed.Fire(), actions, reviews)
    if (tab === "Conversation")
      return conversationRows(pr, view.openRead, history, comments, actions, markdown, () => changed.Fire())
    if (tab === "Threads") {
      const update = () => changed.Fire()
      return threads(
        ctx,
        data,
        pr,
        history,
        view.threads,
        markdown,
        update,
        comments,
        actions,
        (thread) => {
          panels.exit()
          data.changes.reveal(pr, thread)
        },
        width,
      )
    }
    const rows = markdown.description(pr.description || "No description provided.", pr.repo)
    if (pr.canEditDescription) rows.push({ id: "tasks", render: () => actions.description(pr) })
    return rows
  }
  /** @param {Ref} ref @param {string} surface @param {()=>void} [back] @param {number} [width] */
  function render(ref, surface, back, width = 0) {
    if (surface === "queue") preview = prKey(ref)
    changed.Version()
    const page = pages.get(prKey(ref))
    const pr = page?.pr
    const prefix = surface === "queue" ? "loom-preview-" : "loom-detail-"
    const key = [Sessions.Routed()?.id, surface, prKey(ref)].join(":")
    const view = viewOf(Sessions.Routed()?.id || "", surface, prKey(ref))
    const { tab } = view
    const content = [
      ui.row({ w: "full", pl: back ? 0 : 6, align: "center", gap: 5 }, [
        ...(back
          ? [
              ui.iconButton({
                key: prefix + "back",
                icon: "arrow-left",
                label: "Back to pull requests",
                size: "small",
                variant: "ghost",
                onPress: back,
              }),
            ]
          : []),
        ui.text(`${ref.repo} #${ref.number}`, { grow: 1, minW: 0, truncate: true, color: "text-muted", size: 12 }),
        ...(page?.loading ? [ui.loader({ size: 14 })] : []),
        ui.iconButton({
          key: prefix + "refresh",
          icon: "refresh",
          label: "Refresh pull request",
          size: "small",
          variant: "ghost",
          disabled: !!page?.loading,
          onPress: () => void load(ref, true),
        }),
        ui.iconButton({
          key: prefix + "github",
          icon: "github",
          label: "Open on GitHub",
          size: "small",
          variant: "ghost",
          onPress: () => github(ref),
        }),
        ...(surface === "queue"
          ? [
              ui.iconButton({
                key: prefix + "open",
                label: "Open in tab",
                icon: "opencode-worktree-sidebar:loom-expand-h",
                variant: "ghost-muted",
                size: "small",
                onPress: () => open(ref),
              }),
            ]
          : []),
      ]),
    ]
    if (page?.error)
      content.push(ui.text(page.error.slice(0, 500), { size: 13, color: "status-warning", wrap: true, w: "full" }))
    if (pr) {
      data.generation()
      const git = data.git.get(Sessions.Routed()?.directory || "")
      const narrow = width <= 420 && !Dialog.IsOpen("full-width")
      const wide = width >= 580 || Dialog.IsOpen("full-width")
      const details = () => [
        titleRow(ctx, pr, prefix, narrow),
        branchRow(ctx, pr, prefix, () => {
          panels.exit()
          Layout.OpenPanel("pr", { instance: diffInstance(ref) })
        }),
        ui.row({ w: "full", pl: 30, gap: narrow ? 5 : 8, align: "center", wrap: true }, [
          ...byline(ctx, pr, prefix),
          ui.button({
            key: prefix + "review",
            text: "Review PR",
            size: "small",
            onPress: () => {
              const current = Sessions.Routed()
              if (current?.serverId !== "local") return
              panels.exit()
              task.defer(() => {
                if (Sessions.Routed()?.id === current.id) review(current.directory, ref)
              })
            },
          }),
          ...reviews.header(pr, prefix),
        ]),
        ...reviewerRows(ctx, pr, prefix, view.reviewers, () => changed.Fire(), git, wide),
        ...(pr.mergeable === "CONFLICTING" && pr.state === "OPEN" ? actions.agent(pr, "conflicts", "conflicts") : []),
        sectionTabs(prefix, tab, pr, comments, narrow, (name) => {
          view.select(name)
          changed.Fire()
        }),
      ]
      const rows = [{ id: "header", render: details }, ...body(pr, view, page.history, width)]
      const listKey = key + ":" + tab
      const virtual = rows.length > 20 || new Set(rows.flatMap((r) => (r.path ? [r.path] : []))).size > 1
      const editor = write.inline(pr, rows, virtual)
      const position = view.position(rows)
      const version = `${changed.Version()}:${comments.version()}:${narrow}:${git?.branch}:${git?.head}:${git?.behind}`
      const list = discussion(rows, listKey, version, tab, position, virtual)
      content.push(
        tab === "Threads" && (width >= 680 || Dialog.IsOpen("full-width"))
          ? files(rows, list, (index) => {
              view.position.jump(index)
              changed.Fire()
            })
          : list,
        ...(editor ? [editor] : []),
      )
    } else if (!page?.error) content.push(ui.text("Loading pull request…", { size: 13, color: "text-muted" }))
    return ui.col({ key: prefix + "page", w: "full", h: "full", pad: 10, gap: 9, clip: true }, content)
  }
  function refreshVisible() {
    timer = undefined
    const session = Sessions.Routed()
    if (disposed || session?.serverId !== "local") return
    const prefix = ctx.id + ":pr/"
    for (const key of Layout.StoredPanels(session.id)) {
      if (!key.startsWith(prefix)) continue
      const tab = key.slice(ctx.id.length + 1)
      const ref = identity(tab)
      if (ref && Layout.PanelState(tab, session.id) === "visible") {
        void load(ref, true)
        schedule()
      }
    }
  }
  function schedule() {
    if (!timer && !disposed) timer = task.delay(30, refreshVisible)
  }
  ctx.Disposing.Connect(() => {
    disposed = true
    timer?.cancel()
    pages.clear()
  })
  Server.Connected.Connect((connected) => {
    timer?.cancel()
    timer = undefined
    pages.clear()
    changed.Fire()
    if (connected) refreshVisible()
  })
  panels.register(
    {
      id: "pr",
      title: "Pull request",
      launcher: false,
      list: (_, ids) => ids.flatMap(reviewTab),
      focus: (props) => {
        const ref = identity(props.instance || "")
        if (ref && Sessions.Routed()?.serverId === "local") {
          void load(ref)
          schedule()
        }
      },
      render: (props) => {
        const ref = identity(props.instance || "")
        if (!ref || Sessions.Routed()?.serverId !== "local")
          return ui.text("Open a pull request from a local session.", { pad: 16, wrap: true })
        return render(ref, props.instance || "pr", undefined, props.width)
      },
    },
    "Read a pull request without switching branches",
  )
  return {
    render,
    load,
    afterWrite,
    open,
    github,
    markMenu: createMarkMenu(ctx, open, github),
    comments,
    review,
    leavePreview: () => {
      preview = ""
    },
  }
}
module.exports = { installReader }
