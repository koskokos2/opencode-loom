import type { Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { Narrow, ProjectGroup, SessionRow, WorktreeGroup } from "../session-types"

// "Idle after" choices in the sidebar filter, in days.
const IDLE_AFTER_DAYS = [0, 1, 3, 7, 14, 21] as const

export type SidebarFilterDeps = {
  ctx: GuiContext
  FILTER_MENU_WIDTH: 224
  flatOf: (list: ProjectGroup[] | undefined) => { key: string; project: ProjectGroup; worktree: WorktreeGroup }[]
  groupsFor: (needle: string, narrow?: Narrow) => ProjectGroup[] | undefined
  hideIdle: () => boolean
  hideIdleFolders: () => boolean
  idleAfterDays: () => number
  idleFolder: (directory: string) => boolean
  idleFoldersHint: () => string
  idleSession: (session: SessionRow) => boolean
  resetSidebarFilter: () => void
  sessions: Accessor<SessionRow[] | undefined>
  sidebarFiltered: () => boolean
  stores: GuiStores
  ui: Ui
}

export function createSidebarFilter(deps: SidebarFilterDeps) {
  const {
    ctx,
    FILTER_MENU_WIDTH,
    flatOf,
    groupsFor,
    hideIdle,
    hideIdleFolders,
    idleAfterDays,
    idleFolder,
    idleFoldersHint,
    idleSession,
    resetSidebarFilter,
    sessions,
    sidebarFiltered,
    stores,
    ui,
  } = deps
  const SidebarFilter = () => {
    const [open, setOpen] = createSignal(false)
    // The menu is portaled to the body with fixed coordinates, so the narrow sidebar can't clip it.
    const [place, setPlace] = createSignal({ left: 0, top: 0, maxHeight: 0, shield: 0 })
    let root: HTMLDivElement | undefined
    let menu: HTMLDivElement | undefined
    // Enter and Space count no clicks. The menu sits at the end of the page, so from the keyboard it takes focus and
    // gives it back once it has done its job.
    const byKeyboard = (event: MouseEvent) => event.detail === 0
    const leave = () => {
      setOpen(false)
      root?.querySelector("button")?.focus({ preventScroll: true })
    }
    const choose = (run: () => void) => (event: MouseEvent) => {
      run()
      if (byKeyboard(event)) leave()
    }
    const toggle = (event: MouseEvent) => {
      if (!open() && root) {
        const rect = root.getBoundingClientRect()
        const width = FILTER_MENU_WIDTH
        const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
        setPlace({
          left,
          top: rect.bottom + 4,
          maxHeight: Math.max(160, window.innerHeight - rect.bottom - 12),
          shield: Math.max(0, rect.top - 4),
        })
      }
      setOpen(!open())
      if (open() && byKeyboard(event))
        menu?.querySelector<HTMLElement>(".wcp-filter-row")?.focus({ preventScroll: true })
    }
    const onPointer = (event: PointerEvent) => {
      if (!open() || !(event.target instanceof Node)) return
      if (!root?.contains(event.target) && !menu?.contains(event.target)) setOpen(false)
    }
    const onResize = () => setOpen(false)
    window.addEventListener("resize", onResize)
    onCleanup(() => window.removeEventListener("resize", onResize))
    const onKey = (event: KeyboardEvent) => {
      if (!open() || event.key !== "Escape") return
      if (menu?.contains(document.activeElement)) leave()
      else setOpen(false)
    }
    document.addEventListener("pointerdown", onPointer, true)
    document.addEventListener("keydown", onKey, true)
    onCleanup(() => {
      document.removeEventListener("pointerdown", onPointer, true)
      document.removeEventListener("keydown", onKey, true)
    })
    // How many sessions or folders each option is about, computed only while the menu is open.
    const counts = createMemo(() => {
      if (!open()) return undefined
      const rows = sessions() ?? []
      const idle = rows.filter(idleSession).length
      const folders = flatOf(groupsFor("")).map((item) => item.worktree)
      return { idle, idleFolders: folders.filter((item) => idleFolder(item.directory)).length }
    })
    const Row = (props: { label: string; count?: number; checked: boolean; onToggle: () => void }) => (
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={props.checked}
        class="wcp-filter-row"
        onClick={choose(() => props.onToggle())}
      >
        <span class="wcp-filter-label">{props.label}</span>
        <Show when={(props.count ?? 0) > 0}>
          <span class="wcp-filter-count">{props.count}</span>
        </Show>
        <span class="wcp-check" data-checked={props.checked ? "" : undefined} aria-hidden="true" />
      </button>
    )
    const Head = (props: { label: string; reset?: boolean }) => (
      <div class="wcp-filter-head">
        <span>{props.label}</span>
        <Show when={props.reset && sidebarFiltered()}>
          <button type="button" class="wcp-filter-reset" onClick={choose(resetSidebarFilter)}>
            {ctx.t("filter.reset")}
          </button>
        </Show>
      </div>
    )
    return (
      <div class="wcp-filter wts-filter" ref={root}>
        <ui.Tooltip value={ctx.t("filter.title")}>
          <span class="wcp-filter-trigger" data-active={sidebarFiltered() ? "" : undefined}>
            <ui.IconButton
              icon={ctx.icons.filter}
              variant="ghost-muted"
              pressed={open()}
              label={ctx.t("filter.title")}
              onClick={toggle}
            />
          </span>
        </ui.Tooltip>
        <Show when={open()}>
          <Portal>
            {/* Presses on the window's drag region (the title bar above the search) never reach the page, so the
                  outside-press check can't see them; this no-drag strip over it lets them through. */}
            <div class="wts-filter-shield" style={{ height: `${place().shield}px` }} />
            <div
              ref={menu}
              class="wcp-filter-menu wts-filter-menu"
              role="menu"
              aria-label={ctx.t("filter.title")}
              style={{
                left: `${place().left}px`,
                top: `${place().top}px`,
                "max-height": `${Math.min(560, place().maxHeight)}px`,
              }}
            >
              <Head label={ctx.t("filter.head")} reset />
              <Row
                label={ctx.t("filter.hideIdle")}
                count={counts()?.idle}
                checked={hideIdle()}
                onToggle={() => stores.idleSessions.set({ hide: !hideIdle() })}
              />
              <div class="wts-filter-sub">{ctx.t("filter.idleSessionsHint")}</div>
              <div class="wts-filter-age" role="radiogroup" aria-label={ctx.t("filter.idleAfter")}>
                <For each={IDLE_AFTER_DAYS}>
                  {(days) => (
                    <ui.Tooltip value={ctx.t(`filter.idleAfterHint.${days}`)}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={idleAfterDays() === days}
                        class="wts-filter-age-chip"
                        onClick={choose(() => {
                          stores.idleAfter.set({ days })
                          stores.idleSessions.set({ hide: true })
                        })}
                      >
                        {ctx.t(`filter.idleAfter.${days}`)}
                      </button>
                    </ui.Tooltip>
                  )}
                </For>
              </div>
              <div class="wts-filter-sep" />
              <Row
                label={ctx.t("filter.hideIdleFolders")}
                count={counts()?.idleFolders}
                checked={hideIdleFolders()}
                onToggle={() => stores.idleFolders.set({ hide: !hideIdleFolders() })}
              />
              <div class="wts-filter-sub">{idleFoldersHint()}</div>
              <Row
                label={ctx.t("filter.ignoreChanges")}
                checked={stores.idleFolderIgnore.value.changes}
                onToggle={() => {
                  const on = !stores.idleFolderIgnore.value.changes
                  stores.idleFolderIgnore.update((draft) => {
                    draft.changes = on
                    return undefined
                  })
                  if (on) stores.idleFolders.set({ hide: true })
                }}
              />
              <Row
                label={ctx.t("filter.ignoreAhead")}
                checked={stores.idleFolderIgnore.value.ahead}
                onToggle={() => {
                  const on = !stores.idleFolderIgnore.value.ahead
                  stores.idleFolderIgnore.update((draft) => {
                    draft.ahead = on
                    return undefined
                  })
                  if (on) stores.idleFolders.set({ hide: true })
                }}
              />
            </div>
          </Portal>
        </Show>
      </div>
    )
  }
  return SidebarFilter
}
