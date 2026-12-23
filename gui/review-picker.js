const { statusLine } = require("./panel-state")
const { busyButtons } = require("./busy-buttons")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { pasted, valid } = require("./pr-dashboard-model")
const { openReviewPanels } = require("./panel-history")
const { reviewCheckout } = require("./review-checkout")
const { failedRun } = require("./review-failure")
const { choiceKey, reviewTargets } = require("./review-targets")
const { onLocalConnection } = require("./server-events")
const { backButton, failureActions, searchView } = require("./review-view")
/** @typedef {import("./review-checkout").Review} Review */
/** @typedef {import("./review-checkout").Choice} Choice */
/** @typedef {import("./pr-dashboard-model").Ref} Ref */
/** @typedef {RpcResults["githubSearchReviewPrs"]["items"][number]} Item */
/** Enter this soon after the last one is the same press, held: Desktop doesn't mark repeats, and Shift or Alt can be let
 * go first. Covers the usual delay before a key starts repeating. */
const ENTER_REPEAT_MS = 600
/** @param {()=>number} now */
function heldEnter(now) {
  let last = -Infinity
  return () => {
    const before = last
    last = now()
    return last - before < ENTER_REPEAT_MS
  }
}
/** @param {WindowContext} ctx @param {TreeData} data @param {import("./review-checkout").Git} git */
function installReview(ctx, data, git) {
  const resultsList = scrollFades(ctx)
  const targetList = scrollFades(ctx)
  const { Dialog, Sessions, System, Layout } = ctx.services
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  const editor = ctx.CreateEditor()
  const checkout = reviewCheckout(ctx, data, git)
  let source = "",
    message = "",
    progress = ""
  /** The session on screen, or nothing on a draft. @type {string|undefined} */
  let session
  let searching = false
  // Enter pressed during a search acts on its results once they arrive.
  let queued = ""
  const enterHeld = heldEnter(() => System.Now())
  let scoped = false
  let revision = 0
  /** The review being opened, which carries on when its dialog closes. @type {{watched:boolean,key:string}|undefined} */
  let running
  /** @type {import("./git-actions").Run|undefined} */
  let failure
  let disposed = false
  let cursor = 0
  /** @type {Item[]} */
  let items = []
  /** @type {Review|undefined} */
  let review
  /** @type {GitState|undefined} */
  let confirmation
  /** @type {TaskHandle|undefined} */
  let timer
  function clear() {
    revision++
    timer?.cancel()
    progress = message = queued = ""
    searching = false
    items = []
    cursor = 0
    review = confirmation = failure = undefined
  }
  function leave() {
    if (running) running.watched = false
    else clear()
  }
  function close() {
    leave()
    if (Dialog.IsOpen("review-pr")) Dialog.Close()
  }
  /** @param {number} token */
  const active = (token) => token === revision && onScreen()
  const onScreen = () => Dialog.IsOpen("review-pr") && Sessions.Routed()?.id === session
  const isDisposed = () => disposed
  /** @param {unknown} error */
  function failed(error) {
    progress = queued = ""
    searching = false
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
      searching = false
      items = result.items.filter(valid)
      if (!items.length) message ||= noResults(result)
      const key = queued
      queued = ""
      changed.Fire()
      if (key) submit(key)
    } catch (error) {
      if (active(token)) failed(error)
    }
  }
  /** @param {string} [problem] Stays above the results of this search. */
  function find(problem = "") {
    if (running) return
    clear()
    message = problem
    const query = editor.Text().trim()
    if (pasted(query)) message = "Press Enter to choose where to review this pull request."
    else if (!source) message = "Paste a GitHub PR link. To search pull requests, open a folder in OpenCode first."
    else if (query.includes("://")) message = "Paste a GitHub pull request URL."
    else {
      const token = revision
      progress = "Finding pull requests"
      searching = true
      timer = task.delay(0.25, () => {
        // Cancelling this task would also end the search it is waiting for, which then never counts as finished.
        timer = undefined
        void search(query, token)
      })
    }
    changed.Fire()
  }
  /** @param {Ref} ref @param {boolean} [preview] */
  async function choose(ref, preview = false) {
    if (running || progress || !valid(ref)) return
    const token = ++revision
    progress = "Checking the pull request and local branches"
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
      if (!active(token)) return
      failed(error)
      if (items.length || pasted(editor.Text())) return
      focus()
      find(message)
    }
  }
  /** @param {string} key */
  function submit(key) {
    const ref = pasted(editor.Text()) || items.at(cursor)
    if (ref) void choose(ref, key !== "Enter")
  }
  /** @param {Choice} choice @param {GitState} [state] */
  async function pick(choice, state) {
    if (!review || running || progress) return
    if (!state) {
      if (choice !== "preview") return
      const { pr } = review
      const here = session
      close()
      if (here) openReviewPanels(Layout, pr)
      else System.OpenExternal(`https://github.com/${pr.repo}/pull/${pr.number}`)
      return
    }
    if (choice === "stash" && confirmation !== state) {
      confirmation = state
      changed.Fire()
      return
    }
    /** @type {{watched:boolean,key:string}} */
    const run = { watched: true, key: choiceKey(confirmation, choice, state) }
    running = run
    const watched = () => run.watched && onScreen()
    failure = undefined
    progress =
      choice === "preview" || choice === "reuse" ? "Opening the review" : "Verifying and checking out the pull request"
    message = ""
    changed.Fire()
    const { pr } = review
    try {
      const result = await checkout.execute(review, choice, state, watched)
      if (result === true) close()
      else if (result && !isDisposed()) checkout.announce(pr.number, result)
    } catch (error) {
      if (watched()) await recover(error, review)
      else if (!isDisposed()) checkout.notify(error, pr.number)
    }
    running = undefined
    if (!watched()) return clear()
    progress = ""
    changed.Fire()
  }
  // What failed may have changed the folders or the pull request, so the choices are read again under the error.
  /** @param {unknown} error @param {Review} last */
  async function recover(error, last) {
    confirmation = undefined
    failure = failedRun(error)
    failed(error)
    try {
      const next = await checkout.inspect(last.pr, last.source, last.scoped)
      if (!isDisposed()) review = next
    } catch {
      // The error on screen already says what to check.
    }
  }
  /** Leaves for a dialog or session about the failure. @param {(run:NonNullable<typeof failure>)=>void} show */
  function follow(show) {
    const run = failure
    close()
    // Desktop closes this dialog after the press, and only one can be open.
    if (run) task.defer(() => show(run))
  }
  function back() {
    if (running) return
    if (confirmation) confirmation = undefined
    else review = undefined
    message = ""
    failure = undefined
    changed.Fire()
    if (review) return
    focus()
    if (!items.length) find()
  }
  function focus() {
    task.defer(() => {
      if (Dialog.IsOpen("review-pr")) editor.Focus()
    })
  }
  editor.Changed.Connect(() => {
    if (Dialog.IsOpen("review-pr") && !review) find()
  })
  editor.KeyPressed.Connect((key) => {
    if (review || !Dialog.IsOpen("review-pr")) return
    if (key.endsWith("Enter")) {
      const held = enterHeld()
      if (searching && !(held && queued && key === "Enter")) queued = key
    }
    if (progress) return
    if (key.endsWith("Enter")) submit(key)
    else {
      cursor = Math.max(0, Math.min(items.length - 1, cursor + (key === "ArrowDown" ? 1 : -1)))
      changed.Fire()
    }
  })
  /** @param {string} directory @param {Ref} [ref] @param {boolean} [clipboard] */
  function open(directory, ref, clipboard = false) {
    const current = Sessions.Routed()
    if (current && current.serverId !== "local") return
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    else if (Dialog.AnyOpen()) return
    session = current?.id
    if (running) {
      running.watched = true
      Dialog.Open("review-pr")
      changed.Fire()
      return
    }
    clear()
    source = directory
    scoped = !ref && !clipboard
    editor.SetText("")
    Dialog.Open("review-pr")
    if (ref) return void choose(ref)
    focus()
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
            progress
              ? // The choice being carried out has its own spinner.
                statusLine(progress, { busy: !running, px: 0, slot: 10, gap: 8, h: 20 })
              : ui.text(message.slice(0, 500), { w: "full", wrap: true, size: 13, color: "status-warning" }),
          ]
        : []),
      ...(failure && !progress
        ? [
            failureActions(
              () => follow(git.fix),
              () => follow(git.show),
            ),
          ]
        : []),
      ...(review
        ? [reviewTargets(review, confirmation, running?.key, pick, targetList, !!session, buttons)]
        : [
            ...searchView({
              source,
              editor,
              ref,
              items,
              cursor,
              revision,
              now: System.Now(),
              list: resultsList,
              choose,
            }),
          ]),
    ])
  }
  ctx.AddDialog({ id: "review-pr", title: "Review PR", size: "large", render, onDismiss: leave })
  ctx.AddCommand({
    id: "review-pr",
    title: "Loom: Review PR",
    bind: "mod+alt+shift+e",
    editable: true,
    enabled: () => {
      const current = Sessions.Routed()
      return (!current || current.serverId === "local") && !Dialog.AnyOpen() && !ctx.services.Composer.Composing()
    },
    run: () => open(shownFolder(ctx, data), undefined, true),
  })
  Sessions.RoutedChanged.Connect(() => {
    if (Dialog.IsOpen("review-pr") && Sessions.Routed()?.id !== session) close()
  })
  onLocalConnection(ctx, (connected) => {
    if (!connected && Dialog.IsOpen("review-pr")) close()
  })
  ctx.Disposing.Connect(() => {
    disposed = true
    clear()
  })
  return open
}
/** The folder on screen. The home screen has none, so it searches the first one listed.
 * @param {WindowContext} ctx @param {TreeData} data */
function shownFolder(ctx, data) {
  const { Sessions, Tabs } = ctx.services
  const draft = Tabs.List().find((tab) => tab.kind === "draft" && tab.active && tab.server === "local")
  const { hidden } = data.prefs.options()
  const listed = data.groups().groups.find(({ path }) => path && !hidden.has(path))
  return Sessions.Routed()?.directory || draft?.directory || listed?.path || ""
}
/** @param {RpcResults["githubSearchReviewPrs"]} result */
function noResults(result) {
  if (result.status === "mismatch")
    return `That pull request is in ${result.message}, but this folder is ${result.repo}.`
  if (result.status === "no-repo") return "Paste a GitHub PR link to review without a clone."
  if (result.status === "logged-out") return "Sign in to the GitHub CLI."
  if (result.status === "missing") return "Install the GitHub CLI."
  return result.message || "No matching pull requests."
}
module.exports = { installReview }
