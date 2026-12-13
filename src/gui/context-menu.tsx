import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { isMacPlatform } from "../key-hint"
import type { MenuAction, MenuChoice, MenuEntry } from "./menu-types"
import type { GuiContext } from "./plugin-context"

export type ContextMenuDeps = {
  ctx: GuiContext
}

export function createContextMenu(deps: ContextMenuDeps) {
  const { ctx } = deps

  const [menu, setMenu] = createSignal<{
    x: number
    y: number
    items: MenuEntry[]
  }>()
  // The keyboard-highlighted menu item, as an index into `items`; -1 when none.
  const [menuIndex, setMenuIndex] = createSignal(-1)
  const [menuAlt, setMenuAlt] = createSignal(false)
  // macOS menus swap in alternates while ⌥ is held; Windows shows extended menu items with Shift.
  const menuAltMac = isMacPlatform(ctx.desktop?.os)
  const menuAltKey = menuAltMac ? "Alt" : "Shift"
  const menuAltHeld = (event: MouseEvent | KeyboardEvent) => (menuAltMac ? event.altKey : event.shiftKey)
  const shownEntry = (entry: MenuAction): MenuChoice => (menuAlt() && entry.alt) || entry
  // Set while a keyboard shortcut opens a row's menu, so the menu starts with its first item highlighted.
  let menuFromKeyboard = false
  const setMenuFromKeyboard = (value: boolean) => {
    menuFromKeyboard = value
  }
  // Whether the highlight was last moved by keys rather than the pointer.
  let menuKeyboardHighlight = false
  // Matches tree.css: 28px items, 5px separators, 2px padding top and bottom.
  const menuHeight = (items: MenuEntry[]) =>
    items.reduce((height, entry) => height + (entry === "separator" ? 5 : 28), 4)
  const openMenu = (event: MouseEvent, items: MenuEntry[]) => {
    event.preventDefault()
    event.stopPropagation()
    setMenuIndex(menuFromKeyboard ? items.findIndex((entry) => entry !== "separator") : -1)
    menuKeyboardHighlight = menuFromKeyboard
    setMenuAlt(menuAltHeld(event))
    setMenu({ x: event.clientX, y: event.clientY, items })
  }
  const ContextMenu = () => {
    const close = () => setMenu(undefined)
    // While open, the menu takes every key first (capture phase, registered before the pop-up's own handlers), so
    // Escape closes only the menu and arrows, Enter and Tab don't reach the list or tabs behind it.
    const stepIn = (items: MenuEntry[], from: number, by: number) => {
      for (let i = 1; i <= items.length; i++) {
        const next = (from + by * i + items.length * 2) % items.length
        const entry = items.at(next)
        if (entry && entry !== "separator" && !shownEntry(entry).disabled) return next
      }
      return -1
    }
    // A keyboard highlight that lands on an entry the swap disabled moves to the next one Enter can run. The
    // pointer's highlight follows the pointer instead.
    createEffect(
      on(
        menuAlt,
        () => {
          const state = menu()
          const index = menuIndex()
          const entry = state?.items[index]
          if (!state || !menuKeyboardHighlight || !entry || entry === "separator" || !shownEntry(entry).disabled) return
          setMenuIndex(stepIn(state.items, index, 1))
        },
        { defer: true },
      ),
    )
    const onKey = (event: KeyboardEvent) => {
      const state = menu()
      if (!state || event.isComposing) return
      // Only the key itself counts: ⇧F10 opens the menu with Shift already down, which mustn't swap entries.
      if (event.key === menuAltKey) return void setMenuAlt(true)
      const items = state.items
      const step = (from: number, by: number) => {
        menuKeyboardHighlight = true
        return stepIn(items, from, by)
      }
      const consume = () => {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      if (event.key === "Escape") {
        consume()
        close()
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        consume()
        const current = menuIndex()
        const by = event.key === "ArrowDown" ? 1 : -1
        setMenuIndex(step(current === -1 ? (by === 1 ? -1 : 0) : current, by))
      } else if (event.key === "Home" || event.key === "End") {
        consume()
        setMenuIndex(event.key === "Home" ? step(-1, 1) : step(0, -1))
      } else if (event.key === "Enter" || event.key === " ") {
        consume()
        const index = menuIndex()
        const entry = index === -1 ? undefined : items.at(index)
        const shown = entry && entry !== "separator" ? shownEntry(entry) : undefined
        if (shown && !shown.disabled) {
          close()
          shown.run()
        }
      } else if (event.key === "Tab") consume()
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (menu() && event.key === menuAltKey) setMenuAlt(false)
    }
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".wts-menu")) close()
    }
    document.addEventListener("keydown", onKey, true)
    document.addEventListener("keyup", onKeyUp, true)
    document.addEventListener("pointerdown", onPointer, true)
    window.addEventListener("blur", close)
    window.addEventListener("resize", close)
    onCleanup(() => {
      document.removeEventListener("keydown", onKey, true)
      document.removeEventListener("keyup", onKeyUp, true)
      document.removeEventListener("pointerdown", onPointer, true)
      window.removeEventListener("blur", close)
      window.removeEventListener("resize", close)
    })
    const item = (entry: MenuAction, index: number) => {
      const shown = () => shownEntry(entry)
      return (
        <button
          type="button"
          role="menuitem"
          disabled={shown().disabled}
          class="wts-menu-item"
          tabIndex={-1}
          classList={{ "wts-menu-item-highlight": menuIndex() === index }}
          onPointerMove={(event) => {
            menuKeyboardHighlight = false
            setMenuAlt(menuAltHeld(event))
            setMenuIndex(index)
          }}
          onClick={(event) => {
            setMenuAlt(menuAltHeld(event))
            const picked = shown()
            if (picked.disabled) return
            close()
            picked.run()
          }}
        >
          <Show when={entry.alt} fallback={entry.label}>
            {(alt) => (
              // Both labels share one grid cell so the menu keeps its width when ⌥ swaps them.
              <span class="wts-menu-label">
                <span classList={{ "wts-menu-label-hidden": menuAlt() }}>{entry.label}</span>
                <span classList={{ "wts-menu-label-hidden": !menuAlt() }}>{alt().label}</span>
              </span>
            )}
          </Show>
          <Show when={shown().count !== undefined}>
            <span class="wts-menu-count">{shown().count}</span>
          </Show>
        </button>
      )
    }
    return (
      <Show when={menu()}>
        {(state) => {
          let element: HTMLDivElement | undefined
          const [width, setWidth] = createSignal(200)
          // Effects run after the menu is in the DOM and before it paints, so a long label never shows off-screen.
          createEffect(on(state, () => element && setWidth(element.offsetWidth)))
          return (
            <Portal>
              <div
                ref={element}
                class="wts-menu"
                role="menu"
                style={{
                  left: `${Math.max(8, Math.min(state().x, window.innerWidth - width() - 8))}px`,
                  top: `${Math.max(8, Math.min(state().y, window.innerHeight - menuHeight(state().items) - 8))}px`,
                }}
              >
                <For each={state().items}>
                  {(entry, index) =>
                    entry === "separator" ? <div class="wts-menu-separator" role="separator" /> : item(entry, index())
                  }
                </For>
              </div>
            </Portal>
          )
        }}
      </Show>
    )
  }
  return { ContextMenu, menu, openMenu, setMenuFromKeyboard }
}
