// Real Changes components; the host controls and preferences are fixtures.
import { render } from "solid-js/web"
import { createSignal, type JSX } from "solid-js"
import { createChangesPanel } from "../../src/changes-panel"
import type { PageSession } from "../../src/changes-panel/page-channel"
import type { pageReads } from "../../src/changes-panel/page-reads"
import { changesText } from "../../src/gui/text/changes"
import "../../src/changes.css"

export function mount(session: PageSession, reads: ReturnType<typeof pageReads>) {
  const { sessionId: id, directory } = session
  const [width, resize] = createSignal(window.innerWidth)
  const onResize = () => resize(window.innerWidth)
  window.addEventListener("resize", onResize)
  const text: Record<string, string> = changesText
  const host = {
    id: "opencode-worktree-sidebar",
    t: (key: string) => text[key] || key,
    plural: (key: string, n: number) => `${n} ${text[key] || key}`,
    sessions: { current: () => ({ id, directory }) },
    screen: { current: () => undefined },
    layout: { state: () => "visible", side: { width, resize: () => {} } },
    desktop: { os: "macos" },
    appearance: { font: () => "monospace" },
    ui: {
      Icon: () => <svg width="16" height="16" />,
      IconButton: (p: { label: string }) => <button disabled aria-label={p.label} />,
      TextInput: () => <input type="search" />,
      Button: (p: { children: JSX.Element }) => <button disabled>{p.children}</button>,
      Tooltip: (p: { children: JSX.Element }) => <span>{p.children}</span>,
    },
  }
  const rpc = {
    gitChanges: (input: unknown) => reads.request("gitChanges", input),
    gitFileDiff: (input: unknown) => reads.request("gitFileDiff", input),
    gitCommits: (input: unknown) => reads.request("gitCommits", input),
    events: { on: () => () => {} },
  }
  const noop = () => {}
  const panel = createChangesPanel(host as never, {
    rpc: () => rpc as never,
    PolishField: () => <textarea disabled />,
    hasOverlap: () => false,
    retryPush: noop,
    reviewChanges: noop,
    switchBranch: noop,
    changed: noop,
    snapshot: () => undefined,
    fixFailure: noop,
    icons: {
      commit: "commit",
      contextLess: "less",
      contextMore: "more",
      contextAll: "all",
      filter: "filter",
      split: "split",
      pr: "pr",
    } as never,
    prefs: {
      layout: () => "unified",
      setLayout: noop,
      wrap: () => false,
      setWrap: noop,
      ignoreWhitespace: () => false,
      setIgnoreWhitespace: noop,
      contextLines: () => 3,
      setContextLines: noop,
      imageMode: () => "side",
      setImageMode: noop,
      commitOpen: () => false,
      setCommitOpen: noop,
    },
    fileList: { shown: () => true, set: noop, width: () => 0, setWidth: noop },
    scrollSpots: { get: () => undefined, set: noop },
    prompt: () => "",
    commitInstructions: () => undefined,
  })
  document.documentElement.style.height = "100%"
  // The panel is an inline size container. An auto-sized flex item can
  // collapse to zero width even though the diff has all of its rows.
  document.body.style.cssText =
    "height:100%;margin:0;font:13px system-ui;color-scheme:dark;background:#181818;color:#ddd"
  const dispose = render(() => <panel.View sessionID={id} directory={directory} />, document.body)
  return () => {
    window.removeEventListener("resize", onResize)
    dispose()
  }
}
