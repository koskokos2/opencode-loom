const { busyButtons } = require("./busy-buttons")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { prKey } = require("./generated/pr-queue")
const { panelRoute, diffInstance } = require("./panel-history")
const { valid, instance } = require("./pr-dashboard-model")
const { conversations, conversationRows } = require("./pr-conversations")
const { historyPages } = require("./pr-history")
const { startOf, timed } = require("./generated/older-lists")
const { readingViews } = require("./pr-reading")
const { discussionWindows } = require("./pr-window")
const { sectionTabs } = require("./pr-tabs")
const { checkRows } = require("./pr-checks")
const { threads } = require("./pr-threads")
const { titleRow, metaRows } = require("./pr-header")
const { readSummary, summaryView } = require("./pr-summary")
const { panelState } = require("./panel-state")
const { visibleRefresh } = require("./pr-refresh")
const { blockerBand, headDistances } = require("./pr-blockers")
const { markdownRenderer } = require("./pr-markdown")
const { commentActions } = require("./pr-comments")
const { writeDialog } = require("./pr-write-dialog")
const { confirmed } = require("./pr-write")
const { handoff } = require("./pr-handoff")
const { decisions } = require("./pr-decisions")
const { rerunWatch } = require("./pr-reruns")
const { reviewFiles } = require("./pr-files")
const { hasRepo } = require("./pr-repo")
const { reviewedRevisions } = require("./pr-revision")
const { createMarkMenu } = require("./pr-mark")
const { loadError, rule } = require("./pr-parts")
const { onLocalConnection } = require("./server-events")

// Only the panel render can draw images. Keep commenter avatars there, and let
// Rune build deferred rows for text-only sections. Row 0 is the header, which
// sits above the scroll frame; it stays in the rows so saved positions hold.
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
        pb: 28,
        onScroll: measured?.onScroll ?? position.onScroll,
      },
      measured?.content ?? discussionRows(rows, key, version, tab, position, virtual),
    )
  }
}
/** @param {import("./pr-scroll").Row[]} rows @param {string} key @param {string} version @param {string} _tab
 * @param {import("./pr-scroll").Position} position @param {boolean} virtual */
function discussionRows(rows, key, version, _tab, position, virtual) {
  const render = (/** @type {number} */ i) => ui.col({ w: "full" }, rows[i + 1].render())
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

/** @typedef {import("./pr-dashboard-model").Ref} Ref */
/** @typedef {NonNullable<RpcResults["githubPullRequest"]["pr"]>} Detail */
/** @typedef {{loading:boolean,run:number,at:number,error:string,pr?:Detail,summary?:RpcResults["githubPullRequestSummary"]["pr"],summaryAt?:number,history:ReturnType<typeof historyPages>}} Page */
/** @param {string} key @param {Map<string,Page>} pages @param {Rpc} rpc @param {(pr:Detail)=>void} notify
 * @param {()=>string} editing The inline editor's key. */
function createPage(key, pages, rpc, notify, editing) {
  /** @type {Page} */
  const page = {
    loading: false,
    run: 0,
    at: 0,
    error: "",
    history: historyPages(
      rpc,
      () => pages.get(key) === page && !!page.pr,
      (pr) => {
        page.pr = pr
        notify(pr)
      },
      () => page.pr && notify(page.pr),
      editing,
    ),
  }
  return page
}
/** Whether the panel shows something older than the diff tab just read. Its actions apply to the commits it shows, so
 * it has to catch up with the diff. @param {Page|undefined} page @param {Detail} pr @param {number} now */
function outdated(page, pr, now) {
  const shown = page?.pr
  if (!shown || page.loading || now - page.at < 5000) return false
  return shown.headSha !== pr.headSha || shown.base !== pr.base || shown.state !== pr.state
}
/** What the panel last read about a PR and when, however long ago. A failed read since then leaves its age unknown.
 * @param {Page|undefined} page @returns {ReturnType<import("./changes-source").Known>} */
function lastRead(page) {
  if (page?.pr) return { pr: page.pr, at: page.error ? -Infinity : page.at }
  if (page?.summary) return { pr: page.summary, at: page.summaryAt ?? -Infinity }
}
const REPOS_FRESH_MS = 60_000
// Whether a folder belongs to another repository than the PR, so its branch can't be checked out there, and the
// repository of its `origin` and the distance from the PR's head. `otherRepo` is true until they're read. Remotes get added, so they're read again after a
// minute, as is a failed read.
/** @param {WindowContext} ctx @param {Rpc} rpc @param {()=>void} change */
function folderChecks(ctx, rpc, change) {
  const distance = headDistances(rpc, change)
  const now = () => ctx.services.System.Now()
  /** @type {Map<string,{at:number,loaded:boolean,found?:RpcResults["githubFolderRepos"]}>} */
  const folders = new Map()
  /** @param {string} directory @param {Detail} pr @returns {{otherRepo:boolean,origin?:string|null}} */
  const repository = (directory, pr) => {
    if (!directory) return { otherRepo: true, origin: null }
    const folder = folders.get(directory) ?? { at: -Infinity, loaded: false }
    folders.set(directory, folder)
    if (now() - folder.at >= REPOS_FRESH_MS) {
      folder.at = now()
      const before = JSON.stringify(folder.found)
      void rpc("githubFolderRepos", { directories: [directory] })
        .then((found) => (folder.found = found))
        .catch(() => {})
        .finally(() => {
          const first = !folder.loaded
          folder.loaded = true
          if (first || JSON.stringify(folder.found) !== before) change()
        })
    }
    const { found } = folder
    if (!found) return { otherRepo: !folder.loaded, origin: null }
    const none = !found.repos[directory] && !found.remotes?.[directory]?.length
    return { otherRepo: !none && !hasRepo(pr, found, directory), origin: found.repos[directory] }
  }
  /** @param {string} directory @param {GitState|undefined} git @param {Detail} pr */
  return (directory, git, pr) => {
    const found = repository(directory, pr)
    return { ...found, distance: found.otherRepo ? undefined : distance(directory, git, pr, found.origin) }
  }
}
/** @param {string} prefix @param {()=>void} onPress */
function openTabButton(prefix, onPress) {
  return ui.iconButton({
    key: prefix + "open",
    label: "Open in tab",
    icon: "opencode-worktree-sidebar:loom-expand-h",
    variant: "ghost-muted",
    size: "small",
    onPress,
  })
}
/** @param {Ref} ref @param {string} prefix @param {()=>void} back @param {UiNode[]} openTab */
function backRow(ref, prefix, back, openTab) {
  return ui.row({ w: "full", align: "center", gap: 5, pad: 10, shrink: false }, [
    rule("bottom"),
    ui.iconButton({
      key: prefix + "back",
      icon: "arrow-left",
      label: "Back to pull requests",
      size: "small",
      variant: "ghost",
      onPress: back,
    }),
    ui.text(`${ref.repo} #${ref.number}`, { grow: 1, minW: 0, truncate: true, color: "text-muted", size: 12 }),
    ...openTab,
  ])
}
/** Stands in for a PR that hasn't loaded, or couldn't be.
 * @param {string} error @param {string} prefix @param {boolean} loading @param {()=>void} reload
 * @param {ReturnType<typeof busyButtons>} buttons */
function emptyState(error, prefix, loading, reload, buttons) {
  if (!error) return panelState("Loading pull request", { key: prefix + "state", busy: true })
  const retry = buttons.button({
    key: prefix + "refresh",
    text: "Retry",
    icon: "refresh",
    size: "small",
    variant: "ghost",
    busy: loading,
    onPress: reload,
  })
  return panelState(loadError(error), { key: prefix + "state", actions: [retry] })
}
/** @param {string} id */
function identity(id) {
  const route = panelRoute(id)
  if (route?.panel === "pr" && route.repo && route.number) return { repo: route.repo, number: route.number }
}
/** Whether a PR shows in its own tab or as the dashboard's preview.
 * @param {WindowContext} ctx @param {Ref} pr @param {string} preview */
function visibleIn({ services: { Layout, Sessions } }, pr, preview) {
  const session = Sessions.Routed()?.id
  return (
    !!session &&
    (Layout.PanelState(instance(pr), session) === "visible" ||
      (preview === prKey(pr) && Layout.PanelState("prs", session) === "visible"))
  )
}
/** @param {string} id */
function reviewTab(id) {
  const route = panelRoute(id)
  if (!route?.number || !route.repo) return []
  if (route.panel === "changes") return [{ instance: id, title: `#${route.number} changes` }]
  return [{ instance: id, title: `#${route.number} PR`, icon: "opencode-worktree-sidebar:loom-pr" }]
}
/** @param {RpcResults["githubPullRequest"]} result */
function readProblem(result) {
  if (result.status === "logged-out")
    return "The GitHub CLI isn't signed in. Run gh auth login in a terminal, then refresh."
  if (result.status === "missing") return "Install the GitHub CLI (gh) to see your pull requests here."
  return result.message || "Could not read this pull request."
}
/** @param {ReturnType<typeof markdownRenderer>} markdown @param {ReturnType<typeof commentActions>} actions @param {Detail} pr */
function descriptionRows(markdown, actions, pr) {
  const task = actions.task(pr, { id: pr.id, body: pr.description }, !!pr.canEditDescription)
  return markdown.description(pr.description, pr.repo, task)
}
/** Moves to a file's first thread and unfolds it. @param {ReturnType<ReturnType<typeof readingViews>>} view @param {Detail} pr
 * @param {import("./pr-scroll").Row[]} rows @param {string} path */
function showFile(view, pr, rows, path) {
  const index = rows.findIndex((r) => r.path === path)
  if (index < 0) return false
  const thread = pr.threads.find((th) => th.id === rows[index].id)
  view.threads.file.path = path
  if (thread && view.threads.folded(thread)) view.threads.fold(thread)
  view.position.jump(index)
  return true
}
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./panels").installPanels>} panels @param {ReturnType<typeof import("./review-picker").installReview>} review
 * @param {ReturnType<typeof import("./git-actions").installGit>} git @param {import("./pr-decisions").Tracker} merges @param {()=>void} refreshLists */
function installReader(ctx, data, panels, review, git, merges, refreshLists) {
  const { Layout, Sessions, System, Dialog } = ctx.services
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  data.openIn.changed.Connect(() => changed.Fire())
  const comments = conversations(ctx, data.invalidate)
  /** @type {Map<string,Page>} */
  const pages = new Map()
  const viewOf = readingViews(ctx)
  const files = reviewFiles(ctx)
  /** @type {WeakMap<ReturnType<typeof viewOf>,(path:string)=>void>} */
  const fileJumps = new WeakMap()
  const discussion = discussionList(ctx)
  /** @type {Set<string>} */
  const expandedBlockers = new Set()
  const checkoutOf = folderChecks(ctx, data.rpc, () => changed.Fire())
  const refresh = visibleRefresh(ctx, pages, identity, (ref) => void load(ref, true))
  let disposed = false
  /** @param {Ref} pr */
  function afterWrite(pr) {
    if (disposed) return
    // The PR stays on screen. Older comments may have changed, so the loaded ones are read again too.
    pages.get(prKey(pr))?.history.expire()
    void load(pr, true, true)
    // A checked-out branch takes precedence over the list result in Inbox.
    // Both can still contain the thread state from before this write.
    data.refreshBranches()
    refreshLists()
    data.invalidate()
  }
  let preview = ""
  /** @type {((pr:Detail)=>void)[]} */
  const listeners = []
  const onScreen = (/** @type {Detail} */ pr) => visibleIn(ctx, pr, preview)
  const shown = (/** @type {Detail} */ pr) => pages.get(prKey(pr))?.pr ?? pr
  const write = writeDialog(ctx, data.rpc, panels.exit, afterWrite, onScreen, shown)
  const used = (/** @type {Detail} */ pr, /** @type {Detail["threads"]} */ list) =>
    list.forEach((th) => comments.read(pr, th.comments))
  const agent = handoff(ctx, data, panels.exit, used, () => changed.Fire(), buttons)
  const writeRpc = confirmed(data.rpc)
  const actions = commentActions(writeRpc, write.open, agent, write.editing, {
    buttons,
    sending: write.sending,
    ticked: comments.ticked,
  })
  const reruns = rerunWatch(
    (key) => pages.get(key)?.pr,
    (pr) => load(pr, true),
    () => changed.Fire(),
  )
  /** @param {Ref & {headSha?:string}} pr */
  function openDiff(pr) {
    panels.exit()
    Layout.OpenPanel("pr", { instance: diffInstance(pr) })
  }
  const revisions = reviewedRevisions(ctx, openDiff)
  const reviews = decisions(
    ctx,
    writeRpc,
    write.open,
    merges,
    (pr) => void agent.prepare("", pr, "base", true),
    reruns.started,
    revisions.outdated,
    write.sending,
    buttons,
  )
  reviews.changed.Connect(() => changed.Fire())
  /** @param {Ref} ref @param {boolean} [force] @param {boolean} [restart] Drops a read that started before a write. */
  async function load(ref, force = false, restart = false) {
    if (disposed || !valid(ref)) return
    const key = prKey(ref)
    const old = pages.get(key)
    if (old && ((old.loading && !restart) || (!force && System.Now() - old.at < 30000))) return
    const page = old || createPage(key, pages, data.rpc, (pr) => (comments.observed(pr), changed.Fire()), write.editing)
    const run = ++page.run
    const current = () => pages.get(key) === page && page.run === run
    page.loading = true
    pages.delete(key)
    pages.set(key, page)
    if (pages.size > 20) pages.delete(pages.keys().next().value || "")
    changed.Fire()
    if (!page.pr && !page.summary) void readSummary(data.rpc, ref, page, System, () => changed.Fire())
    try {
      const result = await timed(() => data.rpc("githubPullRequest", { repo: ref.repo, number: ref.number }))
      if (!current()) return
      if (result.status === "ok" && result.pr && prKey(result.pr) === key) {
        page.error = ""
        page.pr = page.history.refresh(result.pr, startOf(result))
        revisions.look(result.pr)
        for (const listener of listeners) listener(result.pr)
        comments.observed(page.pr)
        merges.observe(page.pr)
      } else {
        page.error = readProblem(result)
      }
    } catch {
      if (current()) page.error = "Could not reach GitHub through the Loom server."
    } finally {
      if (current()) {
        page.at = System.Now()
        page.loading = false
        changed.Fire()
      }
    }
  }
  /** The PR's diff tab read it. @param {Detail} pr */
  const seen = (pr) => void (outdated(pages.get(prKey(pr)), pr, System.Now()) && load(pr, true))
  /** @param {Ref} ref */
  const known = (ref) => lastRead(pages.get(prKey(ref)))
  /** @param {Ref} ref */
  function open(ref) {
    if (!valid(ref)) return
    if (Sessions.Routed()?.serverId !== "local") return github(ref)
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    panels.exit()
    Layout.OpenPanel("pr", { instance: instance(ref) })
  }
  /** @param {Ref} ref */
  function github(ref) {
    if (valid(ref)) System.OpenExternal(`https://github.com/${ref.repo}/pull/${ref.number}`)
  }
  const markdown = markdownRenderer(System, ctx, panels.exit, () => changed.Fire())
  /** @param {Detail} pr @param {ReturnType<typeof viewOf>} view @param {string} tab @param {Page["history"]} history
   * @param {{width:number,rail:(rows:import("./pr-scroll").Row[])=>UiNode[]}} layout @returns {{bar?:UiNode,rows:import("./pr-scroll").Row[]}} */
  function body(pr, view, tab, history, layout) {
    if (tab === "Checks") return { rows: checkRows(ctx, pr, view.checks, () => changed.Fire(), actions, reviews) }
    if (tab === "Conversation")
      return {
        rows: conversationRows(pr, view.openRead, history, comments, actions, markdown, () => changed.Fire()),
      }
    if (tab === "Threads") {
      const update = () => changed.Fire()
      const reveal = (/** @type {Detail["threads"][number]} */ thread) => {
        panels.exit()
        data.changes.reveal(pr, thread)
      }
      return threads(ctx, data, pr, history, view.threads, markdown, update, comments, actions, reveal, layout)
    }
    return { rows: descriptionRows(markdown, actions, pr) }
  }
  /** @param {Ref} ref @param {string} surface @param {()=>void} [back] @param {number} [width] */
  function render(ref, surface, back, width = 0) {
    if (surface === "queue") preview = prKey(ref)
    changed.Version()
    const page = pages.get(prKey(ref))
    const own = buttons.of(prKey(ref))
    const pr = reruns.apply(page?.pr)
    const prefix = surface === "queue" ? "loom-preview-" : "loom-detail-"
    const key = [Sessions.Routed()?.id, surface, prKey(ref)].join(":")
    const view = viewOf(Sessions.Routed()?.id || "", surface, prKey(ref))
    const reload = () => {
      page?.history.expire()
      void load(ref, true)
    }
    const startReview = () => {
      const current = Sessions.Routed()
      if (current?.serverId !== "local") return
      panels.exit()
      task.defer(() => {
        if (Sessions.Routed()?.id === current.id) review(current.directory, ref)
      })
    }
    const openTab = surface === "queue" ? [openTabButton(prefix, () => open(ref))] : []
    const tools = back ? [] : openTab
    const full = Dialog.IsOpen("full-width")
    /** @type {UiNode[]} */
    const content = back ? [backRow(ref, prefix, back, openTab)] : []
    if (page?.error && !pr) content.push(emptyState(page.error, prefix, page.loading, reload, own))
    if (page && pr) {
      data.generation()
      const directory = Sessions.Routed()?.directory || ""
      const state = data.git.get(directory)
      const narrow = width <= 420 && !full
      const tab = view.tab === "Description" && !pr.description.trim() ? "Threads" : view.tab
      const local = Sessions.Routed()?.serverId === "local"
      content.push(
        // The header spaces on a 4-point scale: 8 between the title and the meta
        // lines, and 8 between those lines.
        ui.col({ w: "full", pl: 16, pr: 16, pt: 14, pb: 12, gap: 8, shrink: false }, [
          titleRow(
            ctx,
            pr,
            prefix,
            { narrow, inline: width > 1500 },
            {
              buttons: own,
              loading: page.loading,
              refresh: reload,
              tools: [...reviews.stateAction(pr, prefix), ...tools],
            },
          ),
          metaRows(ctx, pr, prefix, {
            width,
            full,
            openDiff: () => openDiff(pr),
            update: () => void reviews.updateMenu(pr, prefix + "behind"),
            buttons: own,
            updating: reviews.updating(pr),
            actions: reviews.header(pr, prefix),
          }),
        ]),
        ...blockerBand({
          pr,
          prefix,
          buttons: own,
          error: page.error,
          loading: page.loading,
          git: state,
          ...checkoutOf(directory, state, pr),
          reload,
          checkout: startReview,
          pull: () => {
            panels.exit()
            void git.request("pull", directory)
          },
          showChecks: () => {
            view.select("Checks")
            changed.Fire()
          },
          agent: (source) => actions.agent(pr, source, "blocker-" + source, "ghost"),
          perform: (id, anchor) => void reviews.perform(pr, id, anchor),
          reviews,
          askBase: () => void agent.prepare(prefix + "ask-base", pr, "base", true),
          preparing: agent.preparing(pr),
          canAsk: local,
          open: expandedBlockers,
          change: () => changed.Fire(),
        }),
        sectionTabs(prefix, tab, pr, comments, narrow, (name) => {
          view.select(name)
          changed.Fire()
        }),
      )
      const wide = width >= 720 || full
      const { bar, rows: sectionRows } = body(pr, view, tab, page.history, {
        // At full width Desktop still reports the side panel's width.
        width: full ? 0 : width,
        // The menu can outlive this render, so it jumps through the latest one.
        rail: (threadRows) =>
          files.toggle(threadRows, wide, view.threads.file.path, (path) => fileJumps.get(view)?.(path)),
      })
      const rows = [{ id: "header", render: () => [] }, ...sectionRows]
      const listKey = key + ":" + tab
      const virtual = rows.length > 20 || new Set(rows.flatMap((r) => (r.path ? [r.path] : []))).size > 1
      write.inline(pr, rows)
      const position = view.position(rows)
      const version = `${changed.Version()}:${write.version()}:${comments.version()}:${narrow}:${state?.branch}:${state?.head}:${state?.behind}`
      const list = discussion(rows, listKey, version, tab, position, virtual)
      const jump = (/** @type {string} */ path) => showFile(view, pr, rows, path) && changed.Fire()
      fileJumps.set(view, jump)
      if (bar) content.push(bar)
      content.push(tab === "Threads" ? files.wrap(rows, list, wide, view.threads.file.path, jump) : list)
    } else if (page?.summary && !page.error)
      content.push(
        ...summaryView(ctx, page.summary, prefix, {
          width,
          full,
          tools,
          tab: view.tab,
          markdown,
          openDiff: () => openDiff(ref),
        }),
      )
    else if (!page?.error) content.push(emptyState("", prefix, false, reload, own))
    return ui.col({ key: prefix + "page", w: "full", h: "full", clip: true }, content)
  }
  ctx.Disposing.Connect(() => {
    disposed = true
    refresh.stop()
    pages.clear()
  })
  onLocalConnection(ctx, (connected) => {
    refresh.stop()
    pages.clear()
    changed.Fire()
    if (connected) refresh.now()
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
          refresh.schedule()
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
    poll: refresh.poll,
    revisit: refresh.revisit,
    afterWrite,
    seen,
    known,
    /** @param {(pr:Detail)=>void} listener */
    onRead: (listener) => void listeners.push(listener),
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
module.exports = { folderChecks, installReader }
