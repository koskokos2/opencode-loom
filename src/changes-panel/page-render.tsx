import { createSignal, Show } from "solid-js"
import { render } from "solid-js/web"
import type { Context } from "@opencode/plugin/gui"
import { createChangesPanel } from "../changes-panel"
import { createIndexActivity } from "./index-activity"
import { createPolishField } from "../polish"
import { changesCache, commitsCache, remoteCache, viewedMemory, viewedWrites } from "./caches"
import { prOfChangesTab } from "./pr-ref"
import type { ChangesPanelDeps } from "./deps"
import { controls, pageIcons, theme, translate } from "./page-controls"
import { pageTooltip } from "./page-tooltip"
import type { PageSession } from "./page-channel"
import type { pageReads } from "./page-reads"
import { isTurn, type PagePrefs, type PageState } from "./page-state"
import "../changes.css"
import "../styles/tree/spinner.css"
import "../styles/tree/busy.css"

export function mount(session: PageSession, reads: ReturnType<typeof pageReads>, initial: PageState) {
  const { sessionId: id, send } = session
  const pr = prOfChangesTab(session.tab)
  const comparison = pr ? initial.comparison : undefined
  const directory = comparison?.directory ?? session.directory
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
  const [prefs, setPrefs] = createSignal(initial.prefs)
  const [editor, setEditor] = createSignal(initial.editor)
  const [feedback, setFeedback] = createSignal("")
  let timer: number | undefined
  function show({ title, description }: { title: string; description?: string }) {
    setFeedback(description ? `${title} · ${description.slice(0, 240)}` : title)
    window.clearTimeout(timer)
    timer = window.setTimeout(() => setFeedback(""), 1800)
  }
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
    attach({ text, comment }: { text: string; comment: string }) {
      if (!send({ kind: "quote", text, comment })) show({ title: "Could not attach this change." })
    },
    // The native host inserts the quote and focuses the unsent draft.
    send() {},
    focus() {},
  }
  const host = {
    id: "opencode-worktree-sidebar",
    ui: controls,
    t: translate,
    plural: (key: string, n: number) => translate(`${key}.${n === 1 ? "one" : "other"}`, { count: n }),
    sessions: { current: () => ({ id, directory }) },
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
    gitDraftCommit: (input: unknown) => reads.request("gitDraftCommit", input),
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
    gitFetchPr: async () => ({ ok: !!comparison, head: comparison?.headSha }),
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
  let view = initial.view
  // Native confirmation, repository identity and failure recovery stay outside the page.
  const indexActivity = createIndexActivity(translate)
  const deps: ChangesPanelDeps = {
    indexActivity,
    inspectOnly: !!pr && !initial.review,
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
    prDetails: pr
      ? {
          get: () => ({
            ...pr,
            branch: initial.branch || pr.repo,
            base: comparison?.base ?? "",
            baseSha: comparison?.baseSha,
            id: initial.review?.id,
            headSha: initial.review?.headSha ?? comparison?.headSha,
            title: "",
            url: `https://github.com/${pr.repo}/pull/${pr.number}`,
            state: "open",
          }),
          refresh: () => {},
        }
      : undefined,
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
    fixFailure: () => show({ title: "Open Inbox for Git output and recovery options." }),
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
        <panel.View sessionID={id} directory={directory} pr={pr} remote={!!pr && !comparison} />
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
    working: (draft: boolean) => {
      retryDraft = !pr && draft
      setWorking((seq) => seq + 1)
    },
    turn: () => turnChanged?.(),
    refresh: () => onChange?.({ data: { directory } }),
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
      window.clearTimeout(timer)
      for (const job of pending.values()) window.clearTimeout(job)
    },
  }
}
