// The window around the plugin: a titlebar with titlebar items and a command list, the app's left sidebar markup (the
// plugin's tree attaches to it), the routed session with its side panel tabs, and the dialog and toast layers.
import { createMemo, For, onCleanup, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import type { Command, ComposerPill, MenuItem, Panel, PanelTab, Slot, TitlebarItem } from "@opencode/plugin/gui"
import { matchesBind, type Host } from "./context"
import { ui } from "./ui"

type SlotOf<At extends Slot["at"]> = Extract<Slot, { at: At }>

export function Shell(props: { host: Host }) {
  const host = props.host
  const styles = () => host.list<string>({ id: "style" })
  const slots = <At extends Slot["at"]>(at: At) =>
    host
      .list<Slot>({ id: "slot" })
      .filter((slot): slot is SlotOf<At> => slot.at === at)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const commands = () => host.list<Command>({ id: "command" }).filter((command) => !command.hidden)

  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return
    if (event.key === "Escape") {
      const top = host.dialogs().at(-1)
      if (top) {
        event.preventDefault()
        top.close()
      }
      return
    }
    const command = commands().find((item) => item.bind && item.enabled !== false && matchesBind(item.bind, event))
    if (!command) return
    event.preventDefault()
    void command.run()
  }
  window.addEventListener("keydown", onKey)
  onCleanup(() => window.removeEventListener("keydown", onKey))

  return (
    <>
      <Portal mount={document.head}>
        <For each={styles()}>{(css) => <style data-plugin={host.pluginId}>{css}</style>}</For>
      </Portal>
      <div class="host-window">
        <header class="host-titlebar" aria-label="Titlebar">
          <For each={host.list<TitlebarItem>({ id: "titlebar-item" })}>
            {(item) => (
              <button type="button" class="host-titlebar-item" aria-label={item.label} onClick={() => item.run?.()}>
                <ui.Icon name={item.icon ?? "dot-grid"} />
                {item.label}
              </button>
            )}
          </For>
          <span class="host-spacer" />
          <ui.Menu
            label="Commands"
            trigger="button"
            items={commands().map((command) => ({
              label: command.title,
              disabled: command.enabled === false,
              onSelect: () => void command.run(),
            }))}
          />
        </header>
        <div class="host-body">
          <nav class="host-sidebar" aria-label="Sidebar" data-slot="vertical-tabs-mount">
            <div>
              <div class="shrink-0 flex-col">
                <button type="button">Home</button>
              </div>
              <div aria-hidden="true" />
              <div class="flex-1 min-h-0 host-builtin-list">Built-in session list</div>
            </div>
          </nav>
          <Show
            when={host.current()}
            keyed
            fallback={
              <main class="host-home" aria-label="Home">
                No session open
              </main>
            }
          >
            {(session) => <SessionView host={host} sessionID={session.id} />}
          </Show>
        </div>
        <For each={slots("window.bottom")}>{(slot) => slot.render({})}</For>
      </div>
      <div class="host-dialogs">
        <For each={host.dialogs()}>{(dialog) => <div class="host-dialog-layer">{dialog.render()}</div>}</For>
      </div>
      <section class="host-toasts" aria-label="Notifications">
        <For each={host.toasts()}>
          {(toast) => (
            <div role="status" class="host-toast" data-variant={toast.variant ?? "default"}>
              <strong class="host-toast-title">{toast.title}</strong>
              <Show when={toast.description}>
                <div class="host-toast-description">{toast.description}</div>
              </Show>
              <For each={toast.actions ?? []}>
                {(action) => (
                  <button
                    type="button"
                    onClick={() => {
                      action.run()
                      toast.dismiss()
                    }}
                  >
                    {action.label}
                  </button>
                )}
              </For>
              <button type="button" aria-label="Dismiss" onClick={toast.dismiss}>
                ×
              </button>
            </div>
          )}
        </For>
      </section>
    </>
  )
}

function SessionView(props: { host: Host; sessionID: string }) {
  const host = props.host
  const session = () => host.current()!
  const screen = host.screen
  const info = () => session().server.data.session.get(props.sessionID) as { title?: string } | undefined
  const prefix = `${host.pluginId}:`
  const tabs = createMemo(() => {
    const side = host.sideOf(props.sessionID)
    const open = side.keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
    return host
      .list<Panel>({ id: "panel" })
      .flatMap((panel) =>
        panel.list({ session: session(), screen, open }).map((tab) => ({ panel, tab, key: `${prefix}${tab.id}` })),
      )
  })
  const active = createMemo(() => {
    const side = host.sideOf(props.sessionID)
    return side.opened ? tabs().find((entry) => entry.key === side.active) : undefined
  })
  const panelMenu = () =>
    host
      .list<MenuItem>({ id: "menu-item" })
      .filter((item) => item.menu === "session.panel")
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const pills = () =>
    host.list<ComposerPill>({ id: "composer-pill" }).flatMap((pill) => {
      const view = pill.show({ session: session(), screen })
      return view ? [{ id: pill.id, view }] : []
    })
  const slots = <At extends Slot["at"]>(at: At) =>
    host.list<Slot>({ id: "slot" }).filter((slot): slot is SlotOf<At> => slot.at === at)
  const label = (tab: PanelTab): JSX.Element =>
    tab.label?.({ active: active()?.tab.id === tab.id, preview: false, session: session() }) ?? tab.title

  return (
    <div class="host-pane-row" data-pane-row>
      <main class="host-session" aria-label="Session" data-slot="session-chat-panel">
        <header class="host-session-header">
          <h1 class="host-session-title">{info()?.title || "Untitled"}</h1>
          <For each={slots("session.header")}>
            {(slot) => slot.render({ screen, session: session(), active: true, compact: false })}
          </For>
          <span class="host-spacer" />
          <div role="toolbar" aria-label="Session panels">
            <For each={panelMenu()}>
              {(item) => (
                <button type="button" aria-pressed={item.opened ? "true" : "false"} onClick={() => item.run()}>
                  {item.title}
                </button>
              )}
            </For>
          </div>
        </header>
        <div class="host-transcript">Conversation</div>
        <div class="host-composer">
          <div class="host-pills">
            <For each={pills()}>
              {(pill) => (
                <button type="button" class="host-pill" data-tone={pill.view.tone} onClick={() => pill.view.run?.()}>
                  {pill.view.label}
                </button>
              )}
            </For>
          </div>
          <textarea
            aria-label="Message"
            value={host.composerText()}
            onInput={(event) => host.setComposerText(event.currentTarget.value)}
          />
        </div>
      </main>
      <Show when={active()}>
        <aside class="host-side" id="review-panel" aria-label="Side panel">
          <div class="host-side-tabs">
            <div role="tablist" aria-label="Side panel tabs">
              <For each={tabs()}>
                {(entry) => (
                  <span class="host-side-tab">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={entry.key === active()?.key}
                      onClick={() => host.openPanel(entry.key, props.sessionID)}
                    >
                      {label(entry.tab)}
                    </button>
                    <Show when={entry.tab.closable !== false}>
                      <button
                        type="button"
                        aria-label={`Close ${entry.tab.title}`}
                        onClick={() => host.closePanel(entry.key, props.sessionID)}
                      >
                        ×
                      </button>
                    </Show>
                  </span>
                )}
              </For>
            </div>
            <For each={slots("session.panel.end")}>{(slot) => slot.render({ screen, session: session() })}</For>
          </div>
          <div class="host-side-body" role="tabpanel">
            <Show when={active()} keyed>
              {(entry) => entry.panel.render({ tab: entry.tab, session: session(), screen })}
            </Show>
          </div>
        </aside>
      </Show>
    </div>
  )
}
