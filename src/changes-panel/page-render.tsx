import { createSignal, Show, untrack } from "solid-js"
import { render } from "solid-js/web"
import type { Context } from "@opencode/plugin/gui"
import { createChangesPanel } from "../changes-panel"
import { createIndexActivity } from "./index-activity"
import { createPolishField } from "../polish"
import { changesCache, commitDrafts, commitsCache, remoteCache, viewedMemory, viewedWrites } from "./caches"
import { pageComments } from "./page-comments"
import { prOfChangesTab, prRefKey } from "./pr-ref"
import type { ChangesPanelDeps } from "./deps"
import { controls, pageIcons, theme, translate } from "./page-controls"
import { pageTooltip } from "./page-tooltip"
import { pageToasts } from "./page-toasts"
import { createPagePr } from "./page-pr"
import type { PageSession } from "./page-channel"
import { pageQuote } from "./page-quote"
import type { pageReads } from "./page-reads"
import { type LateResult, isTurn, type PagePrefs, type PageSpot, type PageState } from "./page-state"
import "../changes.css"
import "../styles/tree/spinner.css"
import "../styles/tree/busy.css"

export function mount(session: PageSession, reads: ReturnType<typeof pageReads>, initial: PageState) {
  const { sessionId: id, send } = session
  const pr = prOfChangesTab(session.tab)
  const live = pr && createPagePr(pr, initial, send)
  const current = () => live?.source().directory ?? session.directory
  const directory = current()
  remoteCache.clear()
  viewedMemory.clear()
  viewedWrites.clear()
  theme(initial.theme)
  // Reacquire the native path and commit lists before requesting any file.
  changesCache.delete(directory)
  commitsCache.clear()
  const [visible, setVisible] = createSignal(true)
  const [working, setWorking] = createSignal(initial.working ? 1 : 0)
  // A retry belongs to one explicit Inbox action. A fresh list binds the
  // checkout version before the ordinary Draft path can submit a request.
  let retryDraft = !pr && initial.working && initial.retryDraft === true
  const [readyDraft, setReadyDraft] = createSignal(0)
  let consumed = 0
  function takeDraft() {
    const seq = readyDraft()
    if (!seq || seq !== working() || seq === consumed) return false
    consumed = seq
    return true
  }
  const [revealed, setRevealed] = createSignal<ReturnType<NonNullable<ChangesPanelDeps["revealTarget"]>>>()
  let reveals = 0
  const reveal = ({ path, line, lineOffset }: PageSpot) => {
    if (!pr || !path) return
    setRevealed({ sessionID: id, pr: prRefKey(pr), path, seq: ++reveals, at: { line, lineOffset } })
  }
  if (initial.reveal) reveal(initial.reveal)
  const [branchPr, setBranchPr] = createSignal(initial.branchPr)
  const [prefs, setPrefs] = createSignal(initial.prefs)
  const [editor, setEditor] = createSignal(initial.editor)
  const { show, feedback, run: toastAction, dispose: endToasts } = pageToasts(send)
  const pending = new Map<string, number>()
  function save(field: string, value: unknown, delayKey?: string) {
    if (!delayKey) return send({ kind: "settings", field, value })
    window.clearTimeout(pending.get(delayKey))
    pending.set(
      delayKey,
      window.setTimeout(() => {
        pending.delete(delayKey)
        send({ kind: "settings", field, value })
      }, 100),
    )
  }
  function set<K extends keyof PagePrefs>(field: K, value: PagePrefs[K]) {
    setPrefs((prev) => ({ ...prev, [field]: value }))
    save(field, value, field === "width" ? field : undefined)
  }
  const composer = {
    delivery: visible,
    quotable: visible,
  }
  const host = {
    id: "opencode-worktree-sidebar",
    ui: controls,
    t: translate,
    plural: (key: string, n: number) => translate(`${key}.${n === 1 ? "one" : "other"}`, { count: n }),
    sessions: { current: () => ({ id, directory: current() }) },
    screen: { current: () => ({ composer }) },
    layout: { state: () => (visible() ? "visible" : "listed") },
    desktop: { os: initial.platform },
    appearance: { font: () => "var(--loom-mono)" },
    toast: { show },
    // Discard and retry prompts are handled by their native write handlers.
    dialogs: { confirm: async () => true },
    system: {
      openExternal: () => send({ kind: "openFiles" }),
      copy: async (text: string) => {
        if (text.length > 1024 * 1024 || !send({ kind: "copy", text })) {
          show({ title: "Could not copy the selection." })
          throw new Error("Copy unavailable")
        }
      },
    },
  }
  let onChange: ((event: { data: { directory: string } }) => void) | undefined
  let turnChanged: (() => void) | undefined
  const rpc = {
    gitStage: (input: unknown) => reads.request("gitStage", input),
    gitUnstage: (input: unknown) => reads.request("gitUnstage", input),
    gitRevert: (input: unknown) => reads.request("gitRevert", input),
    gitApplyPatch: (input: unknown) => reads.request("gitApplyPatch", input),
    // The host answers a later page with what was typed when this one asked, if the tab changed in between.
    gitDraftCommit: (input: object) =>
      reads.request("gitDraftCommit", { ...input, typed: commitDrafts.get(directory) ?? "" }),
    gitCommit: (input: unknown) => reads.request("gitCommit", input),
    async gitChanges(input: unknown) {
      const seq = retryDraft ? working() : 0
      retryDraft = false
      const result = await reads.request("gitChanges", input)
      if (
        seq &&
        result &&
        typeof result === "object" &&
        (("version" in result && result.version) || ("unchanged" in result && result.unchanged))
      )
        setReadyDraft(seq)
      return result
    },
    githubPrFiles: (input: unknown) => reads.request("githubPrFiles", input),
    githubViewedFiles: (input: unknown) => reads.request("githubViewedFiles", input),
    githubSetViewed: (input: unknown) => reads.request("githubSetViewed", input),
    githubCommentLines: (input: unknown) => reads.request("githubCommentLines", input),
    gitFetchPr: async () => {
      // Called from the panel's folder effect, which must not run again for each push.
      const head = untrack(() => live?.shown().comparison?.headSha)
      return { ok: !!head, head }
    },
    gitCommits: (input: unknown) => reads.request("gitCommits", input),
    gitRangeFiles: (input: unknown) => reads.request("gitRangeFiles", input),
    gitFileDiff: (input: unknown) => reads.request("gitFileDiff", input),
    gitFileImage: (input: unknown) => reads.request("gitFileImage", input),
    events: {
      on: (_event: string, fn: typeof onChange) => {
        onChange = fn
        return () => {
          onChange = undefined
        }
      },
    },
  }
  const spots = new Map(initial.spots.map((spot) => [spot.view, spot]))
  const comments = pageComments(session)
  // The host doesn't save which of a PR's commits was shown, and an unsent comment belongs to its view.
  let view = initial.view ?? (pr && comments.get().at(0)?.view)
  const [late, setLate] = createSignal<LateResult>()
  // Native confirmation, repository identity and failure recovery stay outside the page.
  const indexActivity = createIndexActivity(translate)
  const deps: ChangesPanelDeps = {
    indexActivity,
    get inspectOnly() {
      return !!live && !live.shown().review
    },
    embedded: true,
    lastTurn: pr
      ? undefined
      : {
          async load() {
            const value = await reads.request("lastTurn", { directory })
            if (!isTurn(value)) throw Error("Missing session diff")
            return value
          },
          watch(_, changed) {
            turnChanged = changed
            return () => {
              turnChanged = undefined
            }
          },
        },
    workingTarget: () =>
      working() ? { sessionID: id, mode: "unstaged", seq: working(), draft: takeDraft } : undefined,
    pullRequest: (folder) => (!pr && folder === directory ? branchPr() : undefined),
    commitBase: (folder) => (!pr && folder === directory ? branchPr()?.base : undefined),
    prDetails: live && { get: live.details, refresh: () => void send({ kind: "refreshPr" }) },
    prStatus: live?.status,
    revealTarget: revealed,
    hold: live?.setHold,
    comments,
    late,
    quote: pageQuote(reads, show),
    offerDraft: show,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the embedded bridge provides the scoped subset used by Changes
    rpc: () => rpc as unknown as ReturnType<ChangesPanelDeps["rpc"]>,
    PolishField: createPolishField({
      t: translate,
      showButton: () => prefs().polish !== false,
      generate: async (text, kind, signal) => {
        const value = await reads.request(
          "polishText",
          { text, kind, instructions: initial.polishPrompt?.trim() || translate("text.polishPrompt") },
          signal,
        )
        if (typeof value !== "string" || !value.trim()) throw Error("Could not polish text")
        return value
      },
      notify: (error) => show({ title: translate(error ? "polish.failed" : "polish.unchanged") }),
    }),
    retryPush: () => send({ kind: "retryPush" }),
    reviewChanges: () => setWorking((seq) => seq + 1),
    fixFailure: (report) => {
      if (!send({ kind: "fix", report })) show({ title: "Could not reach Desktop." })
    },
    reportFailure: (title, report, headline) => {
      if (!send({ kind: "failureReport", title, headline, report })) show({ title, description: headline })
    },
    prompt: (key) => (key === "changes.explainPrompt" && initial.explain?.trim() ? initial.explain : translate(key)),
    commitInstructions: () => "",
    hasOverlap: () => false,
    async checkShipping() {
      try {
        const result = await reads.request("checkShipping", { directory })
        return !!result && typeof result === "object" && "ok" in result && result.ok === true
      } catch {
        show({ title: "Could not verify the checkout. Refresh and try again." })
        return false
      }
    },
    snapshot: () => undefined,
    openIn: (folder, file) => {
      const action = editor()
      if (pr || folder !== directory || !action || (file !== undefined && !action.files)) return
      return {
        label: action.label,
        icon: action.icon === "editor" ? pageIcons.openIn : action.icon,
        run: () => {
          if (!send({ kind: "openIn", file: file ?? null })) show({ title: "Could not reach Desktop." })
        },
      }
    },
    switchBranch: () => send({ kind: "switch" }),
    changed: () => send({ kind: "refresh" }),
    icons: pageIcons,
    prefs: {
      layout: () => prefs().layout,
      setLayout: (value) => set("layout", value),
      wrap: () => prefs().wrap,
      setWrap: (value) => set("wrap", value),
      ignoreWhitespace: () => prefs().ignoreWhitespace,
      setIgnoreWhitespace: (value) => set("ignoreWhitespace", value),
      contextLines: () => prefs().lines,
      setContextLines: (value) => set("lines", value),
      imageMode: () => prefs().image,
      setImageMode: (value) => set("image", value),
      commitOpen: (place) => !!prefs()[place],
      setCommitOpen: (place, value) => set(place, value),
    },
    fileList: {
      shown: () => prefs().files,
      set: (value) => set("files", value),
      width: () => prefs().width,
      setWidth: (value) => set("width", value),
    },
    view: {
      get: () => view,
      set: (_, next) => {
        view = next
        save("view", next)
      },
    },
    scrollSpots: {
      get: (_, name) => spots.get(name),
      set: (_, name, spot) => {
        const value = { ...spot, view: name }
        spots.set(name, value)
        save("scroll", value, name)
      },
    },
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this local adapter implements only the host services used by embedded Changes
  const panel = createChangesPanel(host as unknown as Context, deps)
  const tooltip = pageTooltip()
  const dispose = render(
    () => (
      <>
        <Show when={live} fallback={<panel.View sessionID={id} directory={directory} />}>
          {(tab) => (
            <Show when={tab().source()} keyed>
              {(from) => (
                <panel.View
                  sessionID={id}
                  directory={from.directory ?? session.directory}
                  pr={pr}
                  remote={!from.directory}
                />
              )}
            </Show>
          )}
        </Show>
        <Show when={feedback()}>
          <div role="status" class="loom-feedback">
            {feedback()}
          </div>
        </Show>
      </>
    ),
    document.body,
  )
  return {
    setEditor,
    setBranchPr,
    pr: live,
    reveal,
    toastAction,
    working: (draft: boolean) => {
      retryDraft = !pr && draft
      setWorking((seq) => seq + 1)
    },
    turn: () => turnChanged?.(),
    refresh: () => onChange?.({ data: { directory } }),
    setLate,
    visibility(active: boolean) {
      setVisible(active)
      if (!active) tooltip.hide()
      if (active) turnChanged?.()
      if (active) onChange?.({ data: { directory } })
    },
    dispose() {
      tooltip.dispose()
      dispose()
      indexActivity.finish()
      endToasts()
      for (const job of pending.values()) window.clearTimeout(job)
    },
  }
}
