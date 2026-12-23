import { mock } from "bun:test"
import { join, sep } from "node:path"
import { asDesktop, tasks } from "./tasks"

export { asDesktop, tasks }

/**
 * Wraps a stubbed `Server.RequestAsync` to fail as Desktop does: a GET without a timeout, folder or headers never says
 * which status it failed with.
 */
export function asRequest(call) {
  return async (method, path, body, options) => {
    const reply = await call(method, path, body, options)
    const plain = method === "GET" && !options?.timeout && !options?.directory && !options?.headers
    return plain && !reply.ok ? { ok: false, status: 0, text: "", error: "Request failed" } : reply
  }
}

const nodes =
  "row col box frame text rich button iconButton icon field loader virtualList switch select image tooltip checkbox markdown keybind code embed"

const gui = join(import.meta.dir, "../../gui") + sep

/** Loads a window module afresh, so one loaded earlier against another file's UI stand-in isn't reused. */
export function loadGui(name) {
  mock.module("@opencode/ui", () =>
    Object.fromEntries(nodes.split(" ").map((type) => [type, (...args) => ({ type, args })])),
  )
  for (const path of Object.keys(require.cache)) if (path.startsWith(gui)) delete require.cache[path]
  return require(join(gui, name))
}

export function signal() {
  const listeners = []
  let version = 0
  return {
    Connect: (fn) => listeners.push(fn),
    Version: () => version,
    Fire: (...args) => {
      version++
      for (const fn of listeners) fn(...args)
    },
  }
}

export function editor() {
  let text = ""
  const field = {
    Changed: signal(),
    KeyPressed: signal(),
    Submitted: signal(),
    Text: () => text,
    SetText: (value) => {
      if (value === text) return
      text = value
      field.Changed.Fire()
    },
    SelectionUtf16: () => ({ start: text.length, stop: text.length }),
    Version: () => 0,
    Focused: () => false,
    Focus: () => {},
    SelectAll: () => {},
  }
  return field
}

/** A window whose dialogs, stores and events live in memory. */
export function host({ routed = null, stores = {} } = {}) {
  const state = {
    routed,
    dialog: undefined,
    live: true,
    choice: null,
    menus: [],
    tabs: [],
    panels: [],
    external: [],
    answers: true,
  }
  const values = new Map()
  const events = new Map()
  const dialogs = new Map()
  let request
  // A server Desktop calls disconnected doesn't answer either, unless a test says so.
  const Connected = signal()
  Connected.Connect((connected) => (state.answers = connected))
  const ctx = {
    id: "opencode-worktree-sidebar",
    Disposing: signal(),
    CreateSignal: signal,
    CreateEditor: editor,
    AddDialog: (dialog) => dialogs.set(dialog.id, dialog),
    AddCommand: () => {},
    AddSetting: () => {},
    AddSettings: () => {},
    AddSlot: () => {},
    services: {
      App: { Platform: "macos" },
      Commands: { Keybind: () => null },
      Composer: { Active: () => false, Composing: () => false },
      Dialog: {
        Open: (id) => (state.dialog = id),
        Close: () => (state.dialog = undefined),
        IsOpen: (id) => state.dialog === id,
        AnyOpen: () => !!state.dialog,
      },
      I18n: { Date: (time) => `at ${time}` },
      Layout: { OpenPanel: (id, options) => state.panels.push([id, options]) },
      Menu: {
        OpenAsync: async ({ items }) => {
          state.menus.push(items.flatMap((item) => item.title || []))
          return state.choice
        },
      },
      Models: { List: () => [{ providerId: "sample", modelId: "fast" }] },
      Server: {
        Connected,
        IsLive: () => state.live,
        EncodeUri: encodeURIComponent,
        OnEvent: (name) => {
          if (!events.has(name)) events.set(name, signal())
          return events.get(name)
        },
        get RequestAsync() {
          return request
        },
        /** Tests assign their own answers, which fail as Desktop's do. */
        set RequestAsync(call) {
          const answer = asRequest(call)
          request = asDesktop(async (method, path, body, options) =>
            path === "/api/info" ? { ok: state.answers } : answer(method, path, body, options),
          )
        },
      },
      Servers: { Current: () => "local" },
      Sessions: { Routed: () => state.routed, RoutedChanged: signal() },
      Store: {
        Value: (name, initial) => {
          if (!values.has(name)) {
            let value = stores[name] ?? initial
            const Changed = signal()
            values.set(name, {
              Changed,
              Version: Changed.Version,
              Get: () => value,
              Set: (next) => {
                value = next
                Changed.Fire(next)
              },
            })
          }
          return values.get(name)
        },
      },
      System: {
        Now: () => 1000,
        RandomId: () => "operation",
        OpenExternal: (url) => state.external.push(url),
        ClipboardTextAsync: async () => "",
      },
      Tabs: { List: () => [], Open: (target) => state.tabs.push(target) && "draft", Changed: signal() },
      Toast: { Show: () => {}, Error: () => {} },
    },
  }
  ctx.services.Server.RequestAsync = async () => ({ ok: true, json: { data: { id: "created" } } })
  return {
    ctx,
    state,
    dialogs,
    emit: (name) => events.get(name).Fire({ data: {} }),
    /** What Desktop does for Esc or a click outside. */
    dismiss: () => {
      const { onDismiss } = dialogs.get(state.dialog)
      state.dialog = undefined
      onDismiss?.()
    },
  }
}

/** Every node of a rendered tree, with the rows of its lists. */
export function flatten(node) {
  if (Array.isArray(node)) return node.flatMap(flatten)
  if (!node?.type) return []
  const [props] = node.args
  const rows =
    node.type === "virtualList" ? Array.from({ length: props.count }, (_, i) => props.renderRow(i)) : node.args
  return [node, ...rows.flatMap(flatten)]
}

/** The words a rendered tree shows. */
export function words(node) {
  return flatten(node).flatMap(({ type, args: [content] }) => {
    if (type === "text") return String(content)
    if (type === "button") return content.text
    if (type === "rich") return content.map((part) => part.text ?? part).join("")
    return []
  })
}

/** Props of the node with this key or accessible name. */
export function find(node, name) {
  return flatten(node)
    .map(({ args: [props] }) => props)
    .find((props) => props && !Array.isArray(props) && (props.key === name || props.label === name))
}
