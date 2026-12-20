const ui = require("@opencode/ui")
const { prKey } = require("./generated/pr-queue")
const { panelRoute, diffInstance } = require("./panel-history")
const { valid, instance } = require("./pr-dashboard-model")
const { conversations } = require("./pr-conversations")
const { historyPages } = require("./pr-history")
const { readingViews } = require("./pr-reading")
const { sectionTabs } = require("./pr-tabs")
const { threads, more } = require("./pr-threads")
const { reviewerRows } = require("./pr-reviewers")
const { markdownRenderer } = require("./pr-markdown")
const { commentActions } = require("./pr-comments")
const { writeDialog } = require("./pr-write-dialog")
const { handoff } = require("./pr-handoff")
const { decisions } = require("./pr-decisions")
const { reviewFiles } = require("./pr-files")
const { stateIcon, createMarkMenu } = require("./pr-mark")
const { copyControl } = require("./pr-copy")
const { commentRow } = require("./pr-author")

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

/** @param {Detail} pr @param {string} prefix @param {()=>void} onPress */
function branchRow(pr, prefix, onPress) {
  return ui.row({ gap: 8, pl: 30, align: "center", w: "full" }, [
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
  const write = writeDialog(ctx, data.rpc, panels.exit, afterWrite)
  const actions = commentActions(data.rpc, write, handoff(ctx, data, panels.exit))
  const reviews = decisions(ctx, data.rpc, write, merges)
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
  /** @param {string} title */
  const heading = (title) => ui.text(title, { size: 13, weight: "semibold", wrap: true, w: "full", mt: 6 })
  /** @param {Detail} pr @param {ReturnType<typeof viewOf>} view @param {Page["history"]} history @returns {import("./pr-scroll").Row[]} */
  function body(pr, view, history) {
    const { tab } = view
    if (tab === "Checks") return checkRows(pr, actions, reviews)
    if (tab === "Conversation") {
      const unread = comments.unread(pr)
      return [
        { id: "compose", render: () => [actions.comment(pr)] },
        ...(pr.conversationMore ? [{ id: "older", render: () => more(history, "", "Older comments") }] : []),
        ...(pr.conversation.length
          ? pr.conversation.map((c) => ({
              id: c.id,
              render: () => [
                commentRow(
                  comments.header(pr, c, unread.has(c.id), () => changed.Fire()),
                  [markdown.body(c.body, pr.repo), ...actions.actions(pr, c)],
                ),
              ],
            }))
          : [{ id: "empty", render: () => [heading("No conversation yet")] }]),
      ]
    }
    if (tab === "Threads") {
      const update = () => changed.Fire()
      return threads(ctx, data, pr, history, view.threads, markdown, update, comments, actions, (thread) => {
        panels.exit()
        data.changes.reveal(pr, thread)
      })
    }
    const rows = markdown.description(pr.description || "No description provided.", pr.repo)
    if (pr.canEditDescription) rows.push({ id: "tasks", render: () => actions.description(pr) })
    return rows
  }
  /** @param {Ref} ref @param {string} surface @param {()=>void} [back] @param {number} [width] */
  function render(ref, surface, back, width = 0) {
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
      const details = () => [
        titleRow(ctx, pr, prefix, narrow),
        branchRow(pr, prefix, () => {
          panels.exit()
          Layout.OpenPanel("pr", { instance: diffInstance(ref) })
        }),
        ui.row({ w: "full", pl: 30, gap: narrow ? 5 : 8, align: "center", wrap: true }, [
          ui.text(`@${pr.author} · ${pr.draft ? "Draft" : pr.state}`, {
            size: 12,
            color: "text-muted",
            truncate: true,
            minW: 0,
          }),
          ui.text(pr.headSha.slice(0, 8), { mono: true, color: "text-muted", size: 11 }),
          ui.row({ gap: 6, align: "center", wrap: true }, [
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
        ]),
        ...reviewerRows(pr, prefix, view.reviewers, () => changed.Fire(), git),
        ...(pr.mergeable === "CONFLICTING" && pr.state === "OPEN" ? actions.agent(pr, "conflicts", "conflicts") : []),
        sectionTabs(prefix, tab, pr, comments, narrow, (name) => {
          view.select(name)
          changed.Fire()
        }),
      ]
      const rows = [{ id: "header", render: details }, ...body(pr, view, page.history)]
      const list = ui.virtualList({
        key: key + ":" + tab,
        w: "full",
        grow: 1,
        minH: 0,
        gap: 8,
        count: rows.length,
        estimatedRowHeight: 90,
        version: `${changed.Version()}:${comments.version()}:${narrow}:${git?.branch}:${git?.head}:${git?.behind}`,
        rowKey: (i) => key + ":" + tab + ":" + rows[i].id,
        renderRow: (i) =>
          ui.col({ w: "full", gap: i === 0 ? 4 : 8, px: i > 0 && tab === "Description" ? 6 : 0 }, rows[i].render()),
        ...view.position(rows),
      })
      content.push(
        tab === "Threads" && (width >= 680 || Dialog.IsOpen("full-width"))
          ? files(rows, list, (index) => {
              view.position.jump(index)
              changed.Fire()
            })
          : list,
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
  }
}
/** @param {Detail} pr @param {ReturnType<typeof commentActions>} actions @param {ReturnType<typeof decisions>} reviews @returns {import("./pr-scroll").Row[]} */
function checkRows(pr, actions, reviews) {
  if (!pr.checkItems.length) return [{ id: "empty", render: () => [ui.text("No checks reported", { size: 13 })] }]
  return [
    { id: "reruns", render: () => reviews.checks(pr) },
    ...(pr.checkItems.some((c) => c.status === "fail") && pr.state === "OPEN"
      ? [{ id: "fix-ci", render: () => actions.agent(pr, "ci", "ci") }]
      : []),
    ...pr.checkItems.map((c, i) => ({
      id: `check:${c.jobId || c.name}:${i}`,
      render: () => [
        ui.text(`${c.status} · ${c.name}`, {
          size: 13,
          color: c.status === "pass" ? "status-success" : c.status === "fail" ? "status-danger" : "text-muted",
          wrap: true,
          w: "full",
        }),
        ...(c.jobId && c.status !== "pending" ? reviews.checks(pr, c.jobId) : []),
      ],
    })),
  ]
}
module.exports = { installReader }
