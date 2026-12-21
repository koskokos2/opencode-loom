const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { pasted, valid } = require("./pr-dashboard-model")
const { openReviewPanels } = require("./panel-history")
const { reviewCheckout } = require("./review-checkout")
const { reviewTargets } = require("./review-targets")
const { relativeTime } = require("./generated/agent-activity")
const { stateIcon } = require("./pr-mark")
/** @typedef {import("./review-checkout").Review} Review */
/** @typedef {import("./review-checkout").Choice} Choice */
/** @typedef {import("./pr-dashboard-model").Ref} Ref */
/** @typedef {RpcResults["githubSearchReviewPrs"]["items"][number]} Item */
/** @param {WindowContext} ctx @param {TreeData} data @param {import("./review-checkout").Git} git */
function installReview(ctx, data, git) {
  const resultsList = scrollFades(ctx)
  const targetList = scrollFades(ctx)
  const { Dialog, Sessions, System, Server, Layout, Toast } = ctx.services
  const changed = ctx.CreateSignal()
  const editor = ctx.CreateEditor()
  const checkout = reviewCheckout(ctx, data, git)
  let source = "",
    session = "",
    message = "",
    progress = ""
  let scoped = false
  let revision = 0
  let running = false
  let cursor = 0
  /** @type {Item[]} */
  let items = []
  /** @type {Review|undefined} */
  let review
  /** @type {{choice:Choice,state:GitState}|undefined} */
  let confirmation
  /** @type {TaskHandle|undefined} */
  let timer
  function clear() {
    revision++
    timer?.cancel()
    progress = message = ""
    items = []
    cursor = 0
    review = confirmation = undefined
  }
  function close() {
    clear()
    if (Dialog.IsOpen("review-pr")) Dialog.Close()
  }
  /** @param {number} token */
  const active = (token) => token === revision && Dialog.IsOpen("review-pr") && Sessions.Routed()?.id === session
  /** @param {unknown} error */
  function failed(error) {
    progress = ""
    message = error instanceof Error ? error.message : "Could not start the review. Check the Loom server."
    changed.Fire()
  }
  /** @param {string} query @param {number} token */
  async function search(query, token) {
    if (!active(token)) return
    try {
      const result = await data.rpc("githubSearchReviewPrs", { directory: source, query })
      if (!active(token)) return
      progress = ""
      items = result.items.filter(valid)
      if (!items.length)
        message =
          result.status === "no-repo"
            ? "Paste a GitHub PR link to review without a clone."
            : result.status === "logged-out"
              ? "Sign in to the GitHub CLI."
              : result.status === "missing"
                ? "Install the GitHub CLI."
                : result.message || "No matching pull requests."
      changed.Fire()
    } catch (error) {
      if (active(token)) failed(error)
    }
  }
  function find() {
    if (running) return
    clear()
    const query = editor.Text().trim()
    if (pasted(query)) message = "Press Enter to choose where to review this pull request."
    else if (query.includes("://")) message = "Paste a GitHub pull request URL."
    else {
      const token = revision
      progress = "Finding pull requests…"
      timer = task.delay(0.25, () => void search(query, token))
    }
    changed.Fire()
  }
  /** @param {Ref} ref @param {boolean} [preview] */
  async function choose(ref, preview = false) {
    if (running || progress || !valid(ref)) return
    const token = ++revision
    progress = "Checking the pull request and local branches…"
    message = ""
    changed.Fire()
    try {
      const result = await checkout.inspect(ref, source, scoped && !pasted(editor.Text()))
      if (!active(token)) return
      review = result
      progress = ""
      changed.Fire()
      if (preview) void pick("preview", result.folders.at(0))
    } catch (error) {
      if (active(token)) failed(error)
    }
  }
  /** @param {Choice} choice @param {GitState} [state] */
  async function pick(choice, state) {
    if (!review || running || progress) return
    if (!state) {
      if (choice !== "preview") return
      const ref = review.pr
      close()
      openReviewPanels(Layout, ref)
      return
    }
    if (
      choice !== "preview" &&
      choice !== "reuse" &&
      (!confirmation || confirmation.choice !== choice || confirmation.state !== state)
    ) {
      confirmation = { choice, state }
      changed.Fire()
      return
    }
    const token = ++revision
    running = true
    progress =
      choice === "preview" || choice === "reuse"
        ? "Opening the review…"
        : "Verifying and checking out the pull request…"
    message = ""
    changed.Fire()
    try {
      const ok = await checkout.execute(review, choice, state, () => active(token))
      if (ok && token === revision) close()
    } catch (error) {
      if (active(token)) {
        confirmation = undefined
        failed(error)
      } else if (error instanceof Error) Toast.Error(error.message)
    } finally {
      running = false
      if (active(token)) {
        progress = ""
        changed.Fire()
      }
    }
  }
  function back() {
    if (running) return
    if (confirmation) confirmation = undefined
    else review = undefined
    message = ""
    changed.Fire()
    if (!review)
      task.defer(() => {
        if (Dialog.IsOpen("review-pr")) editor.Focus()
      })
  }
  editor.Changed.Connect(() => {
    if (Dialog.IsOpen("review-pr") && !review) find()
  })
  editor.KeyPressed.Connect((key) => {
    if (review || progress || !Dialog.IsOpen("review-pr")) return
    if (key.endsWith("Enter")) {
      const ref = pasted(editor.Text()) || items.at(cursor)
      if (ref) void choose(ref, key !== "Enter")
    } else {
      cursor = Math.max(0, Math.min(items.length - 1, cursor + (key === "ArrowDown" ? 1 : -1)))
      changed.Fire()
    }
  })
  /** @param {string} directory @param {Ref} [ref] @param {boolean} [clipboard] */
  function open(directory, ref, clipboard = false) {
    const current = Sessions.Routed()
    if (running || current?.serverId !== "local" || !directory) return
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    else if (Dialog.AnyOpen()) return
    clear()
    session = current.id
    source = directory
    scoped = !ref && !clipboard
    editor.SetText("")
    Dialog.Open("review-pr")
    if (ref) return void choose(ref)
    task.defer(() => {
      if (Dialog.IsOpen("review-pr")) editor.Focus()
    })
    find()
    if (!clipboard) return
    const token = revision
    void System.ClipboardTextAsync()
      .catch(() => null)
      .then((text) => {
        if (token !== revision || editor.Text() || !text || !pasted(text)) return
        editor.SetText(text.trim())
        find()
      })
  }
  function render() {
    changed.Version()
    const ref = pasted(editor.Text())
    return ui.col({ w: "full", h: "full", gap: 9, pad: 14, clip: true }, [
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ...(review && !running ? [backButton(back)] : []),
        ui.text("Review PR", { size: 16, weight: "semibold", grow: 1 }),
        ui.button({
          key: "loom-review-close",
          text: running ? "Close" : "Cancel",
          size: "small",
          variant: "ghost-muted",
          onPress: close,
        }),
      ]),
      ...(message || progress
        ? [
            ui.text((progress || message).slice(0, 500), {
              w: "full",
              wrap: true,
              size: 13,
              color: progress ? "text-muted" : "status-warning",
            }),
          ]
        : []),
      ...(review
        ? [reviewTargets(review, confirmation, running, pick, targetList)]
        : [
            ui.text(source, { size: 12, truncate: true, color: "text-muted", help: source }),
            ui.field({
              key: "loom-review-search",
              w: "full",
              editor,
              placeholder: "Search by title, number or GitHub PR link",
              keys: ["ArrowUp", "ArrowDown", "Enter", "Shift+Enter", "alt+Enter"],
              clearable: true,
            }),
            ...(ref
              ? [
                  ui.button({
                    key: "loom-review-link",
                    text: `${ref.repo} #${ref.number}`,
                    onPress: () => void choose(ref),
                  }),
                ]
              : []),
            ...(items.length
              ? [
                  resultsList.list({
                    key: "loom-review-results",
                    w: "full",
                    grow: 1,
                    minH: 0,
                    version: `${revision}:${cursor}`,
                    scrollToIndex: cursor,
                    count: items.length,
                    estimatedRowHeight: 57,
                    rowKey: (i) => "loom-review-" + items[i].number,
                    renderRow: (i) => {
                      const pr = items[i]
                      return ui.frame(
                        {
                          w: "full",
                          role: "button",
                          focusable: true,
                          label: pr.title,
                          pad: 8,
                          gap: 4,
                          radius: 6,
                          fill: i === cursor ? "surface-selected" : undefined,
                          hover: "surface-hover",
                          onPress: (e) => void choose(pr, e.shift || e.alt),
                        },
                        [
                          reviewTitle(pr),
                          ui.text(
                            [
                              pr.draft ? "Draft" : pr.state,
                              pr.author && "@" + pr.author,
                              pr.branch,
                              relativeTime(pr.updated, System.Now()),
                            ]
                              .filter(Boolean)
                              .join(" · "),
                            { size: 12, truncate: true, color: "text-muted" },
                          ),
                        ],
                      )
                    },
                  }),
                ]
              : []),
          ]),
    ])
  }
  ctx.AddDialog({ id: "review-pr", title: "Review PR", size: "large", render, onDismiss: clear })
  ctx.AddCommand({
    id: "review-pr",
    title: "Loom: Review PR",
    bind: "mod+alt+shift+e",
    editable: true,
    enabled: () => Sessions.Routed()?.serverId === "local" && !Dialog.AnyOpen() && !ctx.services.Composer.Composing(),
    run: () => open(Sessions.Routed()?.directory || "", undefined, true),
  })
  Sessions.RoutedChanged.Connect(() => {
    if (Dialog.IsOpen("review-pr") && Sessions.Routed()?.id !== session) close()
  })
  Server.Connected.Connect((connected) => {
    if (!connected && Dialog.IsOpen("review-pr")) close()
  })
  ctx.Disposing.Connect(clear)
  return open
}
/** @param {()=>void} back */
function backButton(back) {
  return ui.iconButton({
    key: "loom-review-back",
    icon: "chevron-left",
    label: "Back",
    variant: "ghost-muted",
    size: "small",
    onPress: back,
  })
}
/** @param {Item} pr */
function reviewTitle(pr) {
  return ui.row({ w: "full", align: "center", gap: 6 }, [
    stateIcon(pr.draft && pr.state === "open" ? "draft" : pr.state),
    ui.text(`#${pr.number} · ${pr.title}`, { size: 13, weight: "medium", grow: 1, minW: 0, truncate: true }),
  ])
}
module.exports = { installReview }
