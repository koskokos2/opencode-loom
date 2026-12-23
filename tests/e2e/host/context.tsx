// The plugin context OpenCode's desktop window passes to a GUI plugin's `setup`, implemented for one window with one
// server. It keeps the window's state in signals the shell (shell.tsx) renders: open session tabs, the routed session,
// each session's side panel tabs, dialogs and toasts, and everything plugins add to the host's registries.
import { batch, createMemo, createSignal, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import type {
  Command,
  ConfirmOptions,
  MenuItem,
  MountedSession,
  PanelState,
  Plugin,
  PromptOptions,
  SelectOptions,
  SessionScreen,
  ToastOptions,
} from "@opencode/plugin/gui"
import type { Fixture } from "../server/fixture"
import { reported, SERVER_ID, type StandInServer } from "./opencode"
import { ui } from "./ui"

type Registry = { id: string }
type Entry = { registry: string; read: () => unknown }
export type Toast = ToastOptions & { id: number; dismiss: () => void }
export type DialogEntry = { id: number; render: () => JSX.Element; close: () => void }

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

/** `mod+shift+e` as the keys a person presses, for display. */
export const keysOf = (bind: string) =>
  bind
    .split("+")
    .map((key) =>
      key === "mod"
        ? isMac
          ? "⌘"
          : "Ctrl"
        : key === "shift"
          ? isMac
            ? "⇧"
            : "Shift"
          : key === "alt"
            ? isMac
              ? "⌥"
              : "Alt"
            : key === "ctrl"
              ? "Ctrl"
              : key.length === 1
                ? key.toUpperCase()
                : key,
    )
/** Whether a keyboard event is `bind`, such as `mod+shift+e`. */
export const matchesBind = (bind: string, event: KeyboardEvent) => {
  const parts = bind.toLowerCase().split("+")
  const key = parts.at(-1)
  const mod = parts.includes("mod")
  return (
    !!key &&
    (event.key.toLowerCase() === key || event.code.toLowerCase() === `key${key}`) &&
    (isMac ? event.metaKey : event.ctrlKey) === mod &&
    event.shiftKey === parts.includes("shift") &&
    event.altKey === parts.includes("alt")
  )
}

function persisted<T>(initial: T) {
  const [value, setValue] = createSignal<T>(structuredClone(initial))
  return {
    get value() {
      return value()
    },
    ready: () => true,
    update(mutate: (draft: T) => undefined) {
      const draft = structuredClone(value())
      mutate(draft)
      setValue(() => draft)
    },
    set(next: T) {
      setValue(() => next)
    },
  }
}

const fill = (template: string, params: Record<string, unknown> = {}) =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => (name in params ? String(params[name]) : match))

export function createHost(definition: Plugin.Definition, server: StandInServer, fixture: Fixture) {
  const pluginId = "opencode-worktree-sidebar"
  const catalog: Partial<Record<string, string>> = definition.i18n?.en ?? {}
  const controller = new AbortController()

  // ---------- Registries ----------
  const [entries, setEntries] = createSignal<Entry[]>([])
  const add = (registry: Registry, item: unknown) => {
    const entry: Entry = {
      registry: registry.id,
      read: typeof item === "function" ? (item as () => unknown) : () => item,
    }
    setEntries((list) => [...list, entry])
    return () => setEntries((list) => list.filter((other) => other !== entry))
  }
  const list = <T,>(registry: Registry) =>
    entries()
      .filter((entry) => entry.registry === registry.id)
      .map((entry) => entry.read() as T | undefined)
      .filter((item): item is T => item !== undefined)

  // ---------- Session tabs and routing ----------
  const [openTabs, setOpenTabs] = createSignal<string[]>([])
  const [routed, setRouted] = createSignal<string | undefined>()
  const projectOf = (directory: string) =>
    fixture.projects.find((project) => project.canonical === directory || project.worktrees.includes(directory))
  const sessionRef = (id: string) => {
    const directory = server.find(id)?.location.directory ?? ""
    return {
      key: `${SERVER_ID}/${id}`,
      id,
      tab: `tab-${id}`,
      server: server.ref,
      pending: false,
      location: { directory },
    }
  }
  // A new object for each visit, as the app routes one: `visit` tells a return from staying.
  const current = createMemo((): MountedSession | undefined => {
    const id = routed()
    if (!id) return undefined
    const ref = sessionRef(id)
    const project = projectOf(ref.location.directory)
    return {
      ...ref,
      visit: {},
      directory: ref.location.directory,
      local: true,
      background: [],
      project: project && {
        id: project.id,
        name: project.name,
        worktree: project.canonical,
        worktrees: [],
        time: { created: 0, updated: 0 },
      },
      listedProject: project && { worktree: project.canonical, name: project.name },
    } as unknown as MountedSession
  })
  const openSession = (id: string, focus = true) =>
    batch(() => {
      if (!openTabs().includes(id)) setOpenTabs((tabs) => [...tabs, id])
      if (focus) setRouted(id)
    })

  // ---------- Side panel tabs, per session ----------
  type Side = { keys: string[]; active?: string; opened: boolean }
  const [sides, setSides] = createStore<Record<string, Side>>({})
  const sideOf = (sessionID: string): Side => sides[sessionID] ?? { keys: [], opened: false }
  const openPanel = (key: string, sessionID: string, background = false) => {
    const side = sideOf(sessionID)
    setSides(sessionID, {
      keys: side.keys.includes(key) ? side.keys : [...side.keys, key],
      active: background && side.active ? side.active : key,
      opened: background ? side.opened || !side.active : true,
    })
  }
  const closePanel = (key: string, sessionID: string) => {
    const side = sideOf(sessionID)
    const keys = side.keys.filter((other) => other !== key)
    setSides(sessionID, {
      keys,
      active: side.active === key ? keys.at(-1) : side.active,
      opened: keys.length > 0 && side.opened,
    })
  }
  const panelState = (key: string, sessionID: string): PanelState => {
    const side = sideOf(sessionID)
    if (!side.keys.includes(key)) return "closed"
    if (side.active !== key) return "open"
    return side.opened && routed() === sessionID ? "visible" : "active"
  }
  const [widths, setWidths] = createStore<Record<string, number>>({})
  const scrolls = new Map<string, { x: number; y: number }>()

  // ---------- Dialogs and toasts ----------
  let nextId = 0
  const [dialogs, setDialogs] = createSignal<DialogEntry[]>([])
  const openDialog = (render: (handle: { close(): void }) => JSX.Element, options?: { replace?: boolean }) => {
    const id = ++nextId
    const handle = { close: () => void setDialogs((open) => open.filter((entry) => entry.id !== id)) }
    if (options?.replace) setDialogs([])
    setDialogs((open) => [...open, { id, render: () => render(handle), close: () => handle.close() }])
    return handle
  }
  const ask = <T,>(render: (finish: (value: T) => void) => JSX.Element, cancelled: T) =>
    new Promise<T>((resolve) => {
      let settled = false
      const handle = openDialog(() => render(finish))
      function finish(value: T) {
        if (settled) return
        settled = true
        handle.close()
        resolve(value)
      }
      // Escape and other host closes resolve as cancelled.
      const close = handle.close
      handle.close = () => {
        close()
        if (!settled) {
          settled = true
          resolve(cancelled)
        }
      }
    })
  const [toasts, setToasts] = createSignal<Toast[]>([])
  const showToast = (options: ToastOptions) => {
    const id = ++nextId
    const dismiss = () => setToasts((shown) => shown.filter((toast) => toast.id !== id))
    setToasts((shown) => [...shown, { ...options, id, dismiss }])
    if (!options.persistent && options.variant !== "loading") setTimeout(dismiss, options.duration ?? 8_000)
    return { dismiss }
  }

  // ---------- What the plugin asked the host to do outside the window ----------
  const outside = { copied: [] as string[], opened: [] as string[], composer: createSignal("") }
  const [composerText, setComposerText] = outside.composer
  const screen: SessionScreen = reported(
    {
      file: reported({} as SessionScreen["file"], "screen.file"),
      comment: reported({ list: () => [] } as unknown as SessionScreen["comment"], "screen.comment"),
      composer: reported(
        {
          text: composerText,
          insert: (text: string) => setComposerText((before) => before + text),
          setText: (text: string) => setComposerText(text),
          model: () => undefined,
          setModel: () => false,
          setVariant: () => false,
          attach: () => {},
          quotable: () => false,
          focus: () => document.querySelector<HTMLTextAreaElement>(".host-composer textarea")?.focus(),
          update: () => {},
          detach: () => {},
          delivery: () => "send",
          send: () => {},
          focused: () => document.activeElement?.closest(".host-composer") !== null,
        } as unknown as SessionScreen["composer"],
        "screen.composer",
      ),
    },
    "screen",
  )

  const stores = Object.fromEntries(
    Object.entries(definition.stores ?? {}).map(([name, declaration]) => [name, persisted(declaration.initial)]),
  )
  const icons = Object.fromEntries(Object.keys(definition.icons ?? {}).map((name) => [name, `${pluginId}.${name}`]))
  const commandBind = (id: string) =>
    list<Command>({ id: "command" }).find((command) => `${pluginId}.${command.id}` === id || command.id === id)?.bind

  const ctx = reported(
    {
      id: pluginId,
      options: {},
      client: server.ref.client,
      signal: controller.signal,
      stores,
      icons,
      add,
      list,
      t: (key: string, params?: Record<string, unknown>) => fill(catalog[key] ?? key, params),
      plural: (key: string, count: number, params?: Record<string, unknown>) => {
        const category = new Intl.PluralRules("en").select(count)
        const template = catalog[`${key}.${category}`] ?? catalog[`${key}.other`] ?? key
        return fill(template, { count, ...params })
      },
      provide: () => () => {},
      use: () => () => ({ status: "inactive", reason: "disabled" }),
      main: () => {
        throw new Error("The stand-in host has no main process")
      },
      ui,
      app: { name: "OpenCode", version: "0.0.0-e2e", channel: "local", platform: "desktop", packaged: false },
      locale: { locale: () => "en", direction: () => "ltr" },
      appearance: { font: () => "ui-monospace, monospace", mode: () => "dark" },
      router: { routing: () => false, path: () => (routed() ? `/session/${routed()}` : "/") },
      servers: { list: () => [SERVER_ID], get: (id: string) => (id === SERVER_ID ? server.ref : undefined) },
      sessions: { current, list: () => openTabs().map(sessionRef) },
      screen: { current: () => (current() ? screen : undefined) },
      tabs: reported(
        {
          list: () => openTabs().map((id) => ({ key: `tab-${id}`, session: sessionRef(id), active: routed() === id })),
          open: (session: { id: string }, options?: { focus?: boolean }) =>
            openSession(session.id, options?.focus ?? true),
          focus: (key: string) => setRouted(key.replace(/^tab-/, "")),
          move: () => {},
          close: (key: string) => {
            const id = key.replace(/^tab-/, "")
            setOpenTabs((tabs) => tabs.filter((tab) => tab !== id))
            if (routed() === id) setRouted(openTabs().at(-1))
          },
        },
        "ctx.tabs",
      ),
      layout: reported(
        {
          narrow: () => false,
          ready: () => true,
          open: (key: string, session: { id: string }, options?: { background?: boolean }) =>
            openPanel(key, session.id, options?.background),
          close: (key: string, session: { id: string }) => closePanel(key, session.id),
          hide: (key: string, session: { id: string }) => {
            if (sideOf(session.id).active === key) setSides(session.id, "opened", false)
          },
          toggle: (key: string, session: { id: string }) =>
            panelState(key, session.id) === "visible"
              ? setSides(session.id, "opened", false)
              : openPanel(key, session.id),
          state: (key: string, session: { id: string }) => panelState(key, session.id),
          stored: (session: { id: string }) => sideOf(session.id).keys,
          side: {
            opened: (session: { id: string }) => sideOf(session.id).opened,
            toggle: (session: { id: string }) => setSides(session.id, "opened", !sideOf(session.id).opened),
            menu: () => list<MenuItem>({ id: "menu-item" }).filter((item) => item.menu === "session.panel"),
            width: (panel: string) => widths[panel],
            resize: (panel: string, width: number) => setWidths(panel, width),
          },
          sidebar: { opened: () => true },
          scroll: {
            get: (session: { id: string }, key: string) => scrolls.get(`${session.id}\n${key}`),
            set: (session: { id: string }, key: string, value: { x: number; y: number }) =>
              scrolls.set(`${session.id}\n${key}`, value),
          },
          settings: () => {
            const page = list<{ title: string; render: () => JSX.Element }>({ id: "settings-page" })[0]
            openDialog(() => <ui.Dialog title={page.title}>{page.render()}</ui.Dialog>)
          },
          project: () => {},
          draft: () => {},
        },
        "ctx.layout",
      ),
      storage: {
        store: (_key: string, options: { initial: unknown }) => persisted(options.initial),
        memory: <T extends object>(_key: string, options: { initial: T }) => {
          const [store, setStore] = createStore<T>(structuredClone(options.initial))
          return [store, (mutation: (draft: T) => void) => setStore((draft) => (mutation(draft), draft))] as const
        },
        remove: () => {},
      },
      system: {
        copy: async (text: string) => void outside.copied.push(text),
        save: async () => false,
        openExternal: (url: string) => void outside.opened.push(url),
      },
      desktop: {
        os: isMac ? "macos" : "linux",
        zoom: () => 1,
        launch: async () => {},
        reveal: async () => true,
        installed: async () => false,
        pick: async () => [],
      },
      dialogs: reported(
        {
          open: openDialog,
          active: () => dialogs().length > 0,
          confirm: (options: ConfirmOptions) =>
            ask<boolean>(
              (finish) => (
                <ui.Dialog
                  title={options.title}
                  description={options.description}
                  footer={
                    <>
                      <ui.Button variant="ghost" onClick={() => finish(false)}>
                        {options.cancel ?? "Cancel"}
                      </ui.Button>
                      <ui.Button variant={options.danger ? "danger" : "submit"} onClick={() => finish(true)}>
                        {options.confirm ?? "OK"}
                      </ui.Button>
                    </>
                  }
                />
              ),
              false,
            ),
          alert: (options: { title: string; description?: string; ok?: string }) =>
            ask<void>(
              (finish) => (
                <ui.Dialog
                  title={options.title}
                  description={options.description}
                  footer={<ui.Button onClick={() => finish()}>{options.ok ?? "OK"}</ui.Button>}
                />
              ),
              undefined,
            ),
          prompt: (options: PromptOptions) =>
            ask<string | undefined>((finish) => {
              const [value, setValue] = createSignal(options.value ?? "")
              return (
                <ui.Dialog
                  title={options.title}
                  description={options.description}
                  footer={<ui.Button onClick={() => finish(value())}>{options.submit ?? "OK"}</ui.Button>}
                >
                  <ui.TextInput
                    label={options.title}
                    placeholder={options.placeholder}
                    value={value()}
                    onInput={setValue}
                    onSubmit={finish}
                    autofocus
                  />
                </ui.Dialog>
              )
            }, undefined),
          select: <T,>(options: SelectOptions<T>) =>
            ask<T | undefined>(
              (finish) => (
                <ui.Dialog title={options.title}>
                  <div role="listbox" aria-label={options.title}>
                    {options.options.map((option) => (
                      <button type="button" role="option" onClick={() => finish(option.value)}>
                        {option.title}
                      </button>
                    ))}
                  </div>
                </ui.Dialog>
              ),
              undefined,
            ),
        },
        "ctx.dialogs",
      ),
      toast: { show: showToast },
      attention: { notify: async () => ({ notification: false, sound: false }) },
      commands: {
        run: (id: string) => {
          const command = list<Command>({ id: "command" }).find((item) => `${pluginId}.${item.id}` === id)
          if (!command) return false
          void command.run()
          return true
        },
      },
      keybinds: {
        keybind: (command: string) => {
          const bind = commandBind(command)
          return bind ? keysOf(bind) : []
        },
        keys: keysOf,
        matches: (command: string, event: KeyboardEvent) => {
          const bind = commandBind(command)
          return !!bind && matchesBind(bind, event)
        },
      },
      links: { open: () => false, exists: () => false },
      embeds: { View: () => null, capture: async () => undefined },
      workspaces: { on: () => () => {} },
    },
    "ctx",
  )

  return {
    ctx,
    pluginId,
    list,
    current,
    routed,
    openTabs,
    openSession,
    sideOf,
    openPanel,
    closePanel,
    panelState,
    setSideOpened: (sessionID: string, opened: boolean) => setSides(sessionID, "opened", opened),
    dialogs,
    toasts,
    screen,
    composerText,
    setComposerText,
    outside,
    dispose: () => controller.abort(),
  }
}

export type Host = ReturnType<typeof createHost>
