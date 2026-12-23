import type { ServerRef, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, Show, Switch } from "solid-js"
import { dropOldest } from "../../lru"
import { loomRpc } from "../../rpc-client"
import type {
  SessionTextMatch,
  SessionTextPreview,
  SessionTextResult,
  SessionTextSearch,
} from "../../rpc/session-types"
import { relativeTime } from "../format"
import type { MenuAction, MenuEntry } from "../menu-types"
import { basename } from "../paths"
import type { GuiContext } from "../plugin-context"
import type { ProjectRow, SessionRow } from "../session-types"

const MESSAGE_SEARCH_DEBOUNCE_MS = 250
// Below this many sessions with every word in the chosen project, history search offers all projects.
const MESSAGE_WIDEN_BELOW = 3
const MESSAGE_CACHE_SIZE = 20
const MESSAGE_SEARCH_SETTING = `"experimental": { "sqlite_fts": true }`

export type MessageResultsDeps = {
  activeID: () => string | undefined
  ClearSearch: (props: { set: (value: string) => void }) => JSX.Element
  ctx: GuiContext
  EmptyState: (props: { children: JSX.Element; actions?: JSX.Element }) => JSX.Element
  isMac: boolean
  labelNow: Accessor<number>
  markTerms: (snippet: string, query: string) => JSX.Element
  menu: Accessor<{ x: number; y: number; items: MenuEntry[] } | undefined>
  messageCache: Map<string, SessionTextSearch>
  messageScope: Accessor<string>
  messageSort: Accessor<"best" | "newest">
  openMenu: (event: MouseEvent, items: MenuEntry[]) => void
  openSession: (id: string) => void
  plainText: (markdown: string) => string
  projects: Accessor<ProjectRow[]>
  server: () => ServerRef | undefined
  sessionMenu: (session: SessionRow) => MenuEntry[]
  sessionsById: Accessor<Map<string, SessionRow>>
  setArchived: (sessionID: string, archived: boolean) => Promise<void> | undefined
  setMessageScope: Setter<string>
  setMessageSort: Setter<"best" | "newest">
  sidebarProjects: () => ProjectRow[]
  ui: Ui
}

export function createMessageResults(deps: MessageResultsDeps) {
  const {
    activeID,
    ClearSearch,
    ctx,
    EmptyState,
    isMac,
    labelNow,
    markTerms,
    menu,
    messageCache,
    messageScope,
    messageSort,
    openMenu,
    openSession,
    plainText,
    projects,
    server,
    sessionMenu,
    sessionsById,
    setArchived,
    setMessageScope,
    setMessageSort,
    sidebarProjects,
    ui,
  } = deps
  // Listens also while History is closed, as its kept answers show again before fresh ones arrive.
  const [deleted, setDeleted] = createSignal<ReadonlySet<string>>(new Set())
  createEffect(() => {
    const data = server()?.data
    if (data)
      onCleanup(data.on("session.deleted", (event) => setDeleted((all) => new Set(all).add(event.data.sessionID))))
  })
  // Sessions whose text matches `query`, through OpenCode's full-text index. Typing searches after a short pause; an
  // empty query asks once anyway, so a missing index shows its setup note straight away. Answers are kept per text
  // and project choice, so showing the list again draws the last answer at once while a fresh one loads.
  const MessageResults = (props: {
    query: () => string
    set: (value: string) => void
    onPick?: () => void
    listRef?: (element: HTMLDivElement) => void
    onScroll?: (event: Event) => void
  }) => {
    // `scope` is "all" or the ID of the project searched.
    type Searched = { query: string; scope: string; value: SessionTextSearch }
    // An answer can come from before a session was deleted, so both leave those out.
    const present = (searched: Searched | undefined): Searched | undefined => {
      if (!searched?.value.results.some((item) => deleted().has(item.sessionID))) return searched
      const results = searched.value.results.filter((item) => !deleted().has(item.sessionID))
      return { ...searched, value: { ...searched.value, results } }
    }
    const [answer, setResult] = createSignal<Searched>()
    const result = createMemo(() => present(answer()))
    const [searching, setSearching] = createSignal(false)
    const [expanded, setExpanded] = createSignal<string>()
    type Place = { id: string; name: string; directory: string; path: string }
    // The project of the session on screen, which the second chip narrows the search to.
    // Compared by value: the open session and the project list update often, and a new object would search again.
    const samePlace = (a: Place | undefined, b: Place | undefined) =>
      a?.id === b?.id && a?.name === b?.name && a?.directory === b?.directory && a?.path === b?.path
    const here = createMemo(
      (): Place | undefined => {
        const directory = ctx.sessions.current()?.directory
        if (!directory) return undefined
        // A session outside every listed project belongs to OpenCode's catch-all project for folders without git,
        // which a folder name would misdescribe, so the chip only shows inside a listed project.
        // Projects can nest (a repo inside a folder that is itself a project), so the deepest folder holding the
        // session names it.
        let best: { row: ProjectRow; depth: number } | undefined
        for (const row of projects())
          for (const folder of row.directories)
            if ((directory === folder || directory.startsWith(`${folder}/`)) && folder.length > (best?.depth ?? -1))
              best = { row, depth: folder.length }
        return best ? { id: best.row.id, name: best.row.name, directory, path: best.row.canonical } : undefined
      },
      undefined,
      { equals: samePlace },
    )
    // The other projects, in sidebar order. A search in one of them is located in its main folder.
    const others = createMemo(
      (): Place[] =>
        sidebarProjects()
          .filter((row) => row.id !== here()?.id)
          .map((row) => ({ id: row.id, name: row.name, directory: row.canonical, path: row.canonical })),
      [],
      { equals: (a, b) => a.length === b.length && a.every((place, index) => samePlace(place, b[index])) },
    )
    const places = () => {
      const place = here()
      return [...(place ? [place] : []), ...others()]
    }
    // A chosen project that's no longer listed falls back to every project.
    const target = (): Place | undefined => {
      const chosen = messageScope()
      if (chosen === "here" || chosen === here()?.id) return here()
      return chosen === "all" ? undefined : others().find((place) => place.id === chosen)
    }
    const scope = () => target()?.id ?? "all"
    const choose = (place: Place | undefined) =>
      setMessageScope(!place ? "all" : place.id === here()?.id ? "here" : place.id)
    const cacheKey = (text: string, scoped: string) => `${scoped}\n${text}`
    let seq = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const fetchResults = (text: string, place: Place | undefined): Promise<SessionTextSearch> => {
      const rpc = loomRpc(server()?.client)
      if (!rpc) return Promise.resolve({ status: "error", results: [] })
      const key = cacheKey(text, place?.id ?? "all")
      return rpc
        .sessionTextSearch(
          { query: text, scope: place ? "project" : "all" },
          place ? { location: { directory: place.directory } } : undefined,
        )
        .catch((cause: unknown): SessionTextSearch => ({
          status: "error",
          message: cause instanceof Error ? cause.message : String(cause),
          results: [],
        }))
        .then((value) => {
          if (value.status !== "error") {
            messageCache.delete(key)
            messageCache.set(key, value)
            if (messageCache.size > MESSAGE_CACHE_SIZE) dropOldest(messageCache)
          }
          return value
        })
    }
    const run = (text: string, place: Place | undefined) => {
      const current = ++seq
      setSearching(true)
      void fetchResults(text, place).then((value) => {
        if (current !== seq) return
        setSearching(false)
        setResult({ query: text, scope: place?.id ?? "all", value })
      })
    }
    // A trailing space stays, as it tells the search the last word is finished.
    const text = () => {
      const trimmed = props.query().trim()
      return trimmed && /\s$/.test(props.query()) ? `${trimmed} ` : trimmed
    }
    createEffect(
      on([text, target], ([searchText, place]) => {
        const scoped = place?.id ?? "all"
        clearTimeout(timer)
        setExpanded(undefined)
        const cached = messageCache.get(cacheKey(searchText, scoped))
        if (cached) setResult({ query: searchText, scope: scoped, value: cached })
        timer = setTimeout(() => run(searchText, place), searchText && !cached ? MESSAGE_SEARCH_DEBOUNCE_MS : 0)
      }),
    )
    onCleanup(() => {
      clearTimeout(timer)
      seq++
    })
    const rerun = () => run(text(), target())
    // Archiving or unarchiving from a result's menu changes its badge, so the results are fetched again.
    createEffect(() => {
      const data = server()?.data
      if (!data) return
      const stops = [data.on("session.archived", rerun), data.on("session.unarchived", rerun)]
      onCleanup(() => stops.forEach((stop) => stop()))
    })
    createEffect(() => {
      const open = expanded()
      if (open && deleted().has(open)) setExpanded(undefined)
    })
    const settled = () => result()?.query === text() && result()?.scope === scope()
    const status = () => result()?.value.status
    const latest = (item: SessionTextResult) => Math.max(0, ...item.matches.map((match) => match.time ?? 0))
    // Sessions with only some of the words stay after the others in either order.
    const results = () => {
      const list = result()?.query ? (result()?.value.results ?? []) : []
      if (messageSort() !== "newest") return list
      const newest = (items: SessionTextResult[]) => items.sort((a, b) => latest(b) - latest(a))
      return [...newest(list.filter((item) => !item.partial)), ...newest(list.filter((item) => item.partial))]
    }
    const complete = (value: SessionTextSearch | undefined) =>
      value?.results.filter((item) => !item.partial).length ?? 0

    // When this project has few sessions with every word, all projects are searched too, both to offer them and to
    // make switching instant.
    const [widerAnswer, setWider] = createSignal<Searched>()
    const wider = createMemo(() => present(widerAnswer()))
    createEffect(() => {
      const current = result()
      if (!settled() || !current?.query || current.scope === "all" || current.value.status !== "ok") return
      if (complete(current.value) >= MESSAGE_WIDEN_BELOW) return
      const { query } = current
      const cached = messageCache.get(cacheKey(query, "all"))
      if (cached) return setWider({ query, scope: "all", value: cached })
      // An answer for text that has since changed would replace the one for the text shown.
      void fetchResults(query, undefined).then((value) => {
        if (text() === query) setWider({ query, scope: "all", value })
      })
    })
    const elsewhere = () => {
      const current = result()
      const other = wider()
      if (!settled() || !current || current.scope === "all" || other?.query !== current.query) return undefined
      const count = complete(other.value)
      if (other.value.status !== "ok" || count <= complete(current.value)) return undefined
      return other.value.limited ? ctx.t("messages.widerMany", { count }) : ctx.plural("messages.wider", count)
    }
    const Wider = () => (
      <Show when={elsewhere()}>
        {(label) => (
          <div class="wts-more wts-text-wider">
            <button type="button" class="wts-more-button" data-wts-key="wider" onClick={() => setMessageScope("all")}>
              {label()}
            </button>
          </div>
        )}
      </Show>
    )
    const copySetting = () =>
      void navigator.clipboard
        .writeText(MESSAGE_SEARCH_SETTING)
        .then(() => ctx.toast.show({ variant: "success", title: ctx.t("messages.copied") }))
        .catch(() => ctx.toast.show({ variant: "error", title: ctx.t("folder.copyFailed") }))
    const titleOf = (item: SessionTextResult) => item.title || ctx.t("untitled")
    const anchorOf = (item: SessionTextResult) =>
      item.matches.find(
        (match): match is SessionTextMatch & { session: string; messageID: string } =>
          !!match.messageID && !!match.session,
      )

    // Puts a pointer to the match in the open session's prompt; with the index on, the agent can read around it.
    const reference = (item: SessionTextResult): MenuAction | undefined => {
      const screen = ctx.screen.current()
      if (!screen || ctx.sessions.current()?.id === item.sessionID) return undefined
      const anchor = anchorOf(item)
      return {
        label: ctx.t("messages.reference"),
        run: () => {
          props.onPick?.()
          screen.composer.insert(
            anchor
              ? ctx.t("messages.referenceMessage", {
                  title: titleOf(item),
                  id: anchor.session,
                  message: anchor.messageID,
                })
              : ctx.t("messages.referenceText", { title: titleOf(item), id: item.sessionID }),
          )
          screen.composer.focus()
        },
      }
    }
    const resultMenu = (item: SessionTextResult): MenuEntry[] => {
      const row = sessionsById().get(item.sessionID)
      const open: MenuAction = {
        label: ctx.t("messages.open"),
        run: () => {
          props.onPick?.()
          openSession(item.sessionID)
        },
      }
      const preview: MenuAction | undefined = anchorOf(item)
        ? {
            label: expanded() === item.sessionID ? ctx.t("messages.hidePreview") : ctx.t("messages.preview"),
            run: () => togglePreview(item.sessionID),
          }
        : undefined
      const rest: MenuEntry[] = row
        ? sessionMenu(row)
        : item.archived
          ? [
              {
                label: ctx.t("messages.unarchive"),
                run: () =>
                  void setArchived(item.sessionID, false)?.catch(() =>
                    ctx.toast.show({ variant: "error", title: ctx.t("unarchive.failed") }),
                  ),
              },
            ]
          : []
      const linked = reference(item)
      return [
        open,
        ...(preview ? [preview] : []),
        ...(linked ? [linked] : []),
        ...(rest.length ? ["separator" as const, ...rest] : []),
      ]
    }
    const who = (match: Pick<SessionTextMatch, "kind" | "time" | "subagent">) =>
      [
        match.subagent ? ctx.t("messages.kind.subagent") : ctx.t(`messages.kind.${match.kind}`),
        match.time ? relativeTime(match.time, labelNow()) : undefined,
      ]
        .filter(Boolean)
        .join(" · ")

    // One result at a time shows the messages around its first match, read from the session's history.
    const [previews, setPreviews] = createSignal<Partial<Record<string, SessionTextPreview | "loading">>>({})
    const togglePreview = (sessionID: string) => {
      if (expanded() === sessionID) return setExpanded(undefined)
      setExpanded(sessionID)
      const item = results().find((entry) => entry.sessionID === sessionID)
      const anchor = item && anchorOf(item)
      if (!anchor) return
      const key = `${anchor.session}\n${anchor.messageID}`
      revealPreview(sessionID)
      // A failed read is tried again the next time the preview opens.
      const existing = previews()[key]
      if (existing === "loading" || existing?.status === "ok") return
      setPreviews((all) => ({ ...all, [key]: "loading" }))
      const rpc = loomRpc(server()?.client)
      void (
        rpc?.sessionTextRead({ sessionID: anchor.session, messageID: anchor.messageID }) ??
        Promise.reject(new Error(ctx.t("messages.failed")))
      )
        .catch((cause: unknown): SessionTextPreview => ({
          status: "error",
          message: cause instanceof Error ? cause.message : String(cause),
          messages: [],
        }))
        .then((value) => {
          setPreviews((all) => ({ ...all, [key]: value }))
          if (expanded() === sessionID) revealPreview(sessionID)
        })
    }
    // Scrolls the result and its preview into view once drawn, so a preview opened at the bottom isn't hidden.
    const revealPreview = (sessionID: string) =>
      requestAnimationFrame(() =>
        list
          ?.querySelector(`[data-result="${CSS.escape(sessionID)}"]`)
          ?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
      )
    const previewOf = (item: SessionTextResult) => {
      const anchor = anchorOf(item)
      return anchor ? previews()[`${anchor.session}\n${anchor.messageID}`] : undefined
    }
    const loadedPreview = (item: SessionTextResult) => {
      const preview = previewOf(item)
      return preview === "loading" ? undefined : preview
    }

    let list: HTMLDivElement | undefined
    // ⌥P and ⇧⌥P move to the next and previous place to search; → and ← open and close the highlighted row's preview.
    const keys = (event: KeyboardEvent) => {
      // Keys the pop-up already acted on (switching tabs), and keys aimed at a menu or a dialog stacked on top.
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || menu()) return
      const owner = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null
      if (owner && list && !owner.contains(list)) return
      // Swallowed even with no project to switch to, so the key doesn't type a character (⌥P is π on a Mac).
      if (event.altKey && event.code === "KeyP") {
        event.preventDefault()
        event.stopPropagation()
        const options = [undefined, ...places()]
        const at = options.findIndex((place) => (place?.id ?? "all") === scope())
        choose(options[(at + (event.shiftKey ? options.length - 1 : 1)) % options.length])
        return
      }
      if (event.altKey || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return
      // In the search box the arrows keep moving the caret until it reaches the end of the text.
      const field = event.target instanceof HTMLInputElement ? event.target : undefined
      if (field && (field.selectionStart !== field.value.length || field.selectionEnd !== field.value.length)) return
      const row = list?.querySelector<HTMLElement>(".wts-text-row[data-wts-highlight]")
      const sessionID = row?.dataset.sessionId
      if (!sessionID || !list?.closest("[data-wts-keys]")) return
      const open = expanded() === sessionID
      if (event.key === "ArrowRight" ? open : !open) return
      event.preventDefault()
      event.stopPropagation()
      togglePreview(sessionID)
    }
    document.addEventListener("keydown", keys, true)
    onCleanup(() => document.removeEventListener("keydown", keys, true))
    // Escape closes an open preview before it clears the search. The pop-up handles Escape on the document, so this
    // listens on the window, which sees the key first.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !expanded() || menu()) return
      const owner = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null
      if (owner && list && !owner.contains(list)) return
      event.preventDefault()
      event.stopPropagation()
      setExpanded(undefined)
    }
    window.addEventListener("keydown", escape, true)
    onCleanup(() => window.removeEventListener("keydown", escape, true))

    // The chips scroll sideways; an edge with more chips past it fades out.
    let chips: HTMLDivElement | undefined
    const fadeChips = () => {
      if (!chips) return
      const { scrollLeft, scrollWidth, clientWidth } = chips
      chips.toggleAttribute("data-fade-start", scrollLeft > 1)
      chips.toggleAttribute("data-fade-end", scrollLeft + clientWidth < scrollWidth - 1)
    }
    // A mouse wheel only scrolls up and down, so that moves the chips sideways too.
    const scrollChips = (event: WheelEvent) => {
      if (!chips || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      event.preventDefault()
      chips.scrollLeft += event.deltaY
    }
    const resize = new ResizeObserver(fadeChips)
    onCleanup(() => resize.disconnect())
    // Keeps the chosen chip in view, including after ⌥P.
    createEffect(
      on([scope, places], () =>
        requestAnimationFrame(() => {
          if (!chips) return
          resize.disconnect()
          resize.observe(chips)
          chips.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" })
          fadeChips()
        }),
      ),
    )

    return (
      <>
        <Show when={places().length > 0 && status() !== "unavailable" && status() !== "unsupported"}>
          <ui.Tooltip placement="bottom" value={ctx.t("messages.scope")} keys={[isMac ? "⌥" : "Alt", "P"]}>
            <div
              class="wts-text-scope"
              role="radiogroup"
              aria-label={ctx.t("messages.scope")}
              ref={(element) => (chips = element)}
              onScroll={fadeChips}
              onWheel={scrollChips}
            >
              <button
                type="button"
                role="radio"
                class="wts-text-chip"
                aria-checked={scope() === "all"}
                onClick={() => choose(undefined)}
              >
                {ctx.t("messages.scope.all")}
              </button>
              <For each={places()}>
                {(place) => (
                  <button
                    type="button"
                    role="radio"
                    class="wts-text-chip"
                    aria-checked={scope() === place.id}
                    title={place.path}
                    onClick={() => choose(place)}
                  >
                    {place.name}
                  </button>
                )}
              </For>
            </div>
          </ui.Tooltip>
        </Show>
        <Switch
          fallback={
            <div class="wts-list-frame">
              <div class="wts-text-status">
                <span aria-live="polite" title={result()?.value.limited ? ctx.t("messages.limitedHint") : undefined}>
                  {result()?.value.limited ? ctx.t("messages.limited") : ctx.plural("messages.count", results().length)}
                </span>
                <Show when={!settled()}>
                  <span class="wts-spinner" title={ctx.t("messages.searching")} />
                </Show>
                <Show when={results().length > 1}>
                  <span class="wts-text-sort" role="radiogroup" aria-label={ctx.t("messages.sort")}>
                    <For each={["best", "newest"] as const}>
                      {(value) => (
                        <button
                          type="button"
                          role="radio"
                          aria-checked={messageSort() === value}
                          onClick={() => setMessageSort(value)}
                        >
                          {ctx.t(`messages.sort.${value}`)}
                        </button>
                      )}
                    </For>
                  </span>
                </Show>
              </div>
              <div
                class="wts-list wts-active-list wts-text-list"
                role="listbox"
                aria-label={ctx.t("dialog.messages")}
                aria-busy={!settled()}
                ref={(element) => {
                  list = element
                  props.listRef?.(element)
                }}
                onScroll={props.onScroll}
              >
                <For each={results()}>
                  {(item, index) => (
                    <>
                      {/* A list box holds only options and groups, so each result's group names its section. */}
                      <Show when={item.partial && !results()[index() - 1]?.partial}>
                        <div class="wts-text-divider" aria-hidden="true" title={ctx.t("messages.partialHint")}>
                          {ctx.t("messages.partial")}
                        </div>
                      </Show>
                      <div
                        role="group"
                        aria-label={item.partial ? `${titleOf(item)}, ${ctx.t("messages.partial")}` : titleOf(item)}
                        data-result={item.sessionID}
                      >
                        <button
                          type="button"
                          role="option"
                          class="wts-row wts-session-row wts-text-row"
                          classList={{ "wts-active": activeID() === item.sessionID }}
                          data-session-id={item.sessionID}
                          data-wts-key={item.sessionID}
                          aria-expanded={anchorOf(item) ? expanded() === item.sessionID : undefined}
                          title={titleOf(item)}
                          onClick={() => {
                            props.onPick?.()
                            openSession(item.sessionID)
                          }}
                          onContextMenu={(event) => openMenu(event, resultMenu(item))}
                        >
                          <span class="wts-stack">
                            <span class="wts-text-head">
                              <span class="wts-label">{titleOf(item)}</span>
                              <Show when={item.fork}>
                                <span class="wts-badge">{ctx.t("messages.fork")}</span>
                              </Show>
                              <Show when={item.archived}>
                                <span class="wts-badge">{ctx.t("messages.archived")}</span>
                              </Show>
                              <span class="wts-muted wts-context" title={item.directory}>
                                {basename(item.directory)}
                              </span>
                              <Show when={anchorOf(item)}>
                                <span
                                  class="wts-add wts-text-expand"
                                  role="button"
                                  tabIndex={0}
                                  aria-label={
                                    expanded() === item.sessionID
                                      ? ctx.t("messages.hidePreview")
                                      : ctx.t("messages.preview")
                                  }
                                  title={`${expanded() === item.sessionID ? ctx.t("messages.hidePreview") : ctx.t("messages.preview")} (→)`}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    togglePreview(item.sessionID)
                                  }}
                                  onKeyDown={(event) => {
                                    if (event.key !== "Enter" && event.key !== " ") return
                                    event.preventDefault()
                                    event.stopPropagation()
                                    togglePreview(item.sessionID)
                                  }}
                                >
                                  <ui.Icon
                                    name={expanded() === item.sessionID ? "chevron-down" : "chevron-right"}
                                    size="small"
                                  />
                                </span>
                              </Show>
                            </span>
                            <For each={item.matches}>
                              {(match) => (
                                <Show
                                  when={match.kind !== "title"}
                                  fallback={<span class="wts-text-snippet">{ctx.t("messages.titleMatch")}</span>}
                                >
                                  <span class="wts-text-snippet">
                                    <span class="wts-text-who">{who(match)}</span>
                                    {markTerms(plainText(match.text), result()?.query ?? "")}
                                  </span>
                                </Show>
                              )}
                            </For>
                          </span>
                        </button>
                        <Show when={expanded() === item.sessionID}>
                          <div class="wts-text-preview">
                            <Switch>
                              <Match when={previewOf(item) === "loading" || !previewOf(item)}>
                                <span class="wts-text-preview-note">
                                  <span class="wts-spinner" /> {ctx.t("messages.previewLoading")}
                                </span>
                              </Match>
                              <Match when={loadedPreview(item)?.status !== "ok"}>
                                <span class="wts-text-preview-note">
                                  {loadedPreview(item)?.message || ctx.t("messages.previewFailed")}
                                </span>
                              </Match>
                              <Match when={!loadedPreview(item)?.messages.length}>
                                <span class="wts-text-preview-note">{ctx.t("messages.previewEmpty")}</span>
                              </Match>
                              <Match when={true}>
                                <For each={loadedPreview(item)?.messages}>
                                  {(message) => (
                                    <div
                                      class="wts-text-preview-message"
                                      classList={{
                                        "wts-text-preview-anchor": message.messageID === anchorOf(item)?.messageID,
                                      }}
                                    >
                                      <span class="wts-text-who">
                                        {who({ ...message, subagent: anchorOf(item)?.subagent })}
                                      </span>
                                      {markTerms(plainText(message.text), result()?.query ?? "")}
                                    </div>
                                  )}
                                </For>
                              </Match>
                            </Switch>
                          </div>
                        </Show>
                      </div>
                    </>
                  )}
                </For>
                <Wider />
              </div>
            </div>
          }
        >
          <Match when={status() === "unavailable"}>
            <EmptyState
              actions={
                <ui.Button size="small" variant="ghost" onClick={copySetting}>
                  {ctx.t("messages.copySetting")}
                </ui.Button>
              }
            >
              <span class="wts-text-setup wts-text-unavailable">
                {ctx.t("messages.unavailable")}
                <code>{MESSAGE_SEARCH_SETTING}</code>
                <span>{ctx.t("messages.unavailableNote")}</span>
              </span>
            </EmptyState>
          </Match>
          <Match when={status() === "unsupported"}>
            <EmptyState>{ctx.t("messages.unsupported")}</EmptyState>
          </Match>
          <Match when={!text()}>
            <EmptyState>
              <span class="wts-text-setup">
                {ctx.t("messages.intro")}
                <span>{ctx.t("messages.syntax")}</span>
              </span>
            </EmptyState>
          </Match>
          <Match when={!settled() && results().length === 0}>
            <EmptyState>
              <ui.Loader size="small" /> <span aria-busy="true">{ctx.t("messages.searching")}</span>
            </EmptyState>
          </Match>
          <Match when={settled() && status() === "error"}>
            <EmptyState
              actions={
                <ui.Button size="small" variant="ghost" busy={searching()} onClick={rerun}>
                  {ctx.t("retry")}
                </ui.Button>
              }
            >
              {result()?.value.message || ctx.t("messages.failed")}
            </EmptyState>
          </Match>
          <Match when={settled() && results().length === 0}>
            <EmptyState
              actions={
                <>
                  <Show when={elsewhere()}>
                    {(label) => (
                      <ui.Button size="small" variant="ghost" onClick={() => setMessageScope("all")}>
                        {label()}
                      </ui.Button>
                    )}
                  </Show>
                  <ClearSearch set={props.set} />
                </>
              }
            >
              {ctx.t("messages.none")}
            </EmptyState>
          </Match>
        </Switch>
      </>
    )
  }
  return MessageResults
}
