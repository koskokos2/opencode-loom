const ui = require("@opencode/ui")
const { prKey } = require("./generated/pr-queue")
const { panelRoute, diffInstance } = require("./panel-history")
const { valid, instance } = require("./pr-dashboard-model")
const { conversations } = require("./pr-conversations")
const { historyPages } = require("./pr-history")
const { readingViews, tabs } = require("./pr-reading")
const { threads, more } = require("./pr-threads")
const { reviewerRows } = require("./pr-reviewers")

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
/** @param {WindowContext["services"]["System"]} system */
function markdownRenderer(system) {
  /** @param {string} source */
  return function markdown(source) {
    return ui.markdown({
      source: source.slice(0, 64000),
      w: "full",
      size: "normal",
      onLink: (e) => {
        if (e.href && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/[^\s\\]+$/i.test(e.href)) system.OpenExternal(e.href)
      },
    })
  }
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
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./panels").installPanels>} panels @param {ReturnType<typeof import("./review-picker").installReview>} review */
function installReader(ctx, data, panels, review) {
  const { Layout, Sessions, System, Server, Dialog } = ctx.services
  const changed = ctx.CreateSignal()
  const comments = conversations(ctx, data.invalidate)
  /** @type {Map<string,Page>} */
  const pages = new Map()
  const viewOf = readingViews(ctx)
  /** @type {TaskHandle|undefined} */
  let timer
  let disposed = false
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
  const markdown = markdownRenderer(System)
  /** @param {string} title */
  const heading = (title) => ui.text(title, { size: 13, weight: "semibold", wrap: true, w: "full", mt: 6 })
  /** @param {Detail} pr @param {ReturnType<typeof viewOf>} view @param {Page["history"]} history @returns {import("./pr-scroll").Row[]} */
  function body(pr, view, history) {
    const { tab } = view
    if (tab === "Checks") return checkRows(pr)
    if (tab === "Conversation") {
      const unread = comments.unread(pr)
      return [
        ...(pr.conversationMore ? [{ id: "older", render: () => more(history, "", "Older comments") }] : []),
        ...(pr.conversation.length
          ? pr.conversation.map((c) => ({
              id: c.id,
              render: () => [
                ui.row({ w: "full", align: "center", gap: 6 }, [
                  ui.text((unread.has(c.id) ? "● " : "") + "@" + c.author, {
                    grow: 1,
                    minW: 0,
                    truncate: true,
                    size: 13,
                    weight: "semibold",
                  }),
                  ...(pr.viewer === c.author
                    ? []
                    : [
                        ui.button({
                          key: "loom-comment-" + c.id,
                          size: "small",
                          variant: "ghost-muted",
                          text: unread.has(c.id) ? "Mark read" : "Mark unread",
                          onPress: () => {
                            comments.mark(pr, c, unread.has(c.id))
                            changed.Fire()
                          },
                        }),
                      ]),
                ]),
                markdown(c.body),
              ],
            }))
          : [{ id: "empty", render: () => [heading("No conversation yet")] }]),
      ]
    }
    if (tab === "Threads") return threads(pr, history, view.threads, markdown, () => changed.Fire())
    return [{ id: "description", render: () => [markdown(pr.description || "No description provided.")] }]
  }
  /** @param {Ref} ref @param {string} surface @param {()=>void} [back] */
  function render(ref, surface, back) {
    changed.Version()
    const page = pages.get(prKey(ref))
    const pr = page?.pr
    const prefix = surface === "queue" ? "loom-preview-" : "loom-detail-"
    const key = [Sessions.Routed()?.id, surface, prKey(ref)].join(":")
    const view = viewOf(Sessions.Routed()?.id || "", surface, prKey(ref))
    const { tab } = view
    const content = [
      ui.row({ w: "full", align: "center", gap: 5 }, [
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
          ? [ui.button({ key: prefix + "open", text: "Open in tab", size: "small", onPress: () => open(ref) })]
          : []),
      ]),
    ]
    if (page?.error)
      content.push(ui.text(page.error.slice(0, 500), { size: 13, color: "status-warning", wrap: true, w: "full" }))
    if (pr) {
      const details = () => [
        ui.text(pr.title, {
          key: prefix + "title",
          size: 17,
          weight: "semibold",
          wrap: true,
          w: "full",
          color: "text-strong",
        }),
        ui.text(`${pr.draft ? "Draft" : pr.state} · @${pr.author} · ${pr.branch} → ${pr.base}`, {
          size: 13,
          wrap: true,
          w: "full",
        }),
        ui.row({ gap: 8, align: "center", w: "full", wrap: true }, [
          ui.button({
            key: prefix + "files",
            text: `${pr.files} ${pr.files === 1 ? "file" : "files"}`,
            size: "small",
            variant: "ghost-muted",
            onPress: () => {
              panels.exit()
              Layout.OpenPanel("pr", { instance: diffInstance(ref) })
            },
          }),
          ui.text(`+${pr.additions}`, { color: "status-success", size: 12 }),
          ui.text(`−${pr.deletions}`, { color: "status-danger", size: 12 }),
          ui.text(pr.headSha.slice(0, 8), { color: "text-muted", size: 12 }),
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
        ]),
        ...reviewerRows(pr, prefix, view.reviewers, () => changed.Fire()),
        ui.row(
          { w: "full", gap: 4, wrap: true },
          tabs.map((name) =>
            ui.button({
              key: prefix + name.toLowerCase(),
              text: name,
              size: "small",
              variant: tab === name ? "neutral" : "ghost-muted",
              pressed: tab === name,
              onPress: () => {
                view.select(name)
                changed.Fire()
              },
            }),
          ),
        ),
      ]
      const rows = [{ id: "header", render: details }, ...body(pr, view, page.history)]
      content.push(
        ui.virtualList({
          key: key + ":" + tab,
          w: "full",
          grow: 1,
          minH: 0,
          gap: 8,
          count: rows.length,
          estimatedRowHeight: 90,
          version: changed.Version(),
          rowKey: (i) => key + ":" + tab + ":" + rows[i].id,
          renderRow: (i) => ui.col({ w: "full", gap: 8 }, rows[i].render()),
          ...view.position(rows),
        }),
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
        if (!ref || Sessions.Routed()?.serverId !== "local") return ui.text("Open a pull request from a local session.")
        return render(ref, props.instance || "pr")
      },
    },
    "Read a pull request without switching branches",
  )
  return {
    render,
    load,
    open,
    github,
    comments,
    review,
    branch: (/** @type {Ref} */ ref) => pages.get(prKey(ref))?.pr?.branch,
  }
}
/** @param {Detail} pr @returns {import("./pr-scroll").Row[]} */
function checkRows(pr) {
  if (!pr.checkItems.length) return [{ id: "empty", render: () => [ui.text("No checks reported", { size: 13 })] }]
  return pr.checkItems.map((c, i) => ({
    id: `check:${c.jobId || c.name}:${i}`,
    render: () => [
      ui.text(`${c.status} · ${c.name}`, {
        size: 13,
        color: c.status === "pass" ? "status-success" : c.status === "fail" ? "status-danger" : "text-muted",
        wrap: true,
        w: "full",
      }),
    ],
  }))
}
module.exports = { installReader }
