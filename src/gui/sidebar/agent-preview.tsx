import { Slot } from "@opencode/plugin/gui"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { SERVER } from "../plugin-context"
import { loadedSession } from "../session-info"
import { formatElapsed } from "../format"
import type { SessionRow } from "../session-types"
import type { SidebarItemsDeps } from "./sidebar-items"
import { createAgentRuns } from "./agent-runs"

export function createAgentPreview(d: SidebarItemsDeps) {
  const { ctx, stores, running, needsAttention } = d
  const ui = ctx.ui
  const server = () => ctx.servers.get(SERVER)
  const runs = createAgentRuns(server)
  const [selected, select] = createSignal<{ id: string; anchor: HTMLElement; pinned: boolean }>()
  const mode = () => stores.agentPreview.value.mode
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => clearTimeout(timer)
  const close = () => {
    cancel()
    select(undefined)
  }
  onCleanup(cancel)
  function hover(row: SessionRow, anchor: HTMLElement) {
    if (mode() !== "hover" || selected()?.pinned) return
    cancel()
    if (selected()?.anchor === anchor) return
    timer = setTimeout(() => {
      if (anchor.isConnected) select({ id: row.id, anchor, pinned: false })
    }, 400)
  }
  function leave() {
    cancel()
    if (!selected()?.pinned) timer = setTimeout(close, 180)
  }
  function pin(row: SessionRow, anchor: HTMLElement) {
    cancel()
    if (selected()?.pinned && selected()?.id === row.id) return close()
    select({ id: row.id, anchor, pinned: true })
  }
  createEffect(() => {
    if (mode() === "off" || (selected() && ctx.dialogs.active())) close()
  })
  function Panel(props: { row: SessionRow; anchor: HTMLElement }) {
    const id = () => props.row.id
    const run = () => runs[id()]
    const data = () => server()?.data
    const children = createMemo(() => {
      const host = data()
      return host?.session.active().filter((child) => child !== id() && host.session.root(child) === id()) ?? []
    })
    const waiting = () => needsAttention(id())
    const request = () => {
      const host = data()
      return (
        host &&
        [...host.session.form.sessions(), ...host.session.permission.sessions()].find(
          (x) => host.session.root(x) === id(),
        )
      )
    }
    const jump = (target: string) => {
      close()
      d.openSession(target)
    }
    const [now, tick] = createSignal(Date.now())
    const age = () => Math.max(0, now() - (run()?.at ?? props.row.updated))
    const tasks = () => run()?.tasks ?? []
    const failed = () => run()?.errors ?? 0
    let panel!: HTMLDivElement
    onMount(() => {
      const clock = setInterval(() => {
        if (!props.anchor.isConnected) close()
        else tick(Date.now())
      }, 1000)
      const layout = () => {
        const rect = props.anchor.getBoundingClientRect()
        panel.style.left = `${Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8, rect.right + 8))}px`
        panel.style.top = `${Math.max(8, Math.min(innerHeight - panel.offsetHeight - 8, rect.top - 12))}px`
      }
      layout()
      const resize = new ResizeObserver(layout)
      resize.observe(panel)
      const outside = (e: Event) => {
        if (e.target instanceof Node && !panel.contains(e.target) && !props.anchor.contains(e.target)) close()
      }
      const escape = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }
      document.addEventListener("pointerdown", outside, true)
      document.addEventListener("keydown", escape, true)
      document.addEventListener("scroll", outside, true)
      window.addEventListener("resize", layout)
      onCleanup(() => {
        clearInterval(clock)
        resize.disconnect()
        document.removeEventListener("pointerdown", outside, true)
        document.removeEventListener("keydown", escape, true)
        document.removeEventListener("scroll", outside, true)
        window.removeEventListener("resize", layout)
      })
    })
    return (
      <div
        ref={panel}
        class="wts-preview"
        role="dialog"
        aria-label={ctx.t("agent.title")}
        onMouseEnter={cancel}
        onMouseLeave={leave}
      >
        <header>
          <strong>{props.row.title}</strong>
          <small>{d.elapsed(props.row)}</small>
          <button type="button" aria-label={ctx.t("agent.close")} onClick={close}>
            ×
          </button>
        </header>
        <p>
          {waiting() ? ctx.t("waiting") : running(id()) ? ctx.t("running") : ctx.t("agent.idle")}{" "}
          {run()?.tool ?? run()?.last}
        </p>
        <small>{ctx.t("agent.last", { time: formatElapsed(age()) })}</small>
        <Show when={!waiting() && running(id()) && run() && age() > 300000}>
          <p class="wts-attention">{ctx.t("agent.stall")}</p>
        </Show>
        <Show when={failed() >= 3}>
          <p class="wts-attention">{ctx.t("agent.failed", { tool: run()?.failed ?? "", count: failed() })}</p>
        </Show>
        <Show when={tasks().length}>
          <progress max={tasks().length} value={tasks().filter((t) => t.done).length} />
          <For each={tasks()}>
            {(task) => (
              <div>
                {task.done ? "✓" : "○"} {task.text}
              </div>
            )}
          </For>
        </Show>
        <Show when={run()?.reported.length}>
          <details>
            <summary>{ctx.t("agent.files", { count: run()?.reported.length ?? 0 })}</summary>
            <For each={run()?.reported}>{(file) => <div>{file.path}</div>}</For>
          </details>
        </Show>
        <Show when={run()?.tests.length}>
          <small>
            {ctx.t("agent.tests", {
              count: run()?.tests.length ?? 0,
              failed: run()?.tests.filter((t) => !t.ok).length ?? 0,
            })}
          </small>
        </Show>
        <For each={children()}>
          {(child) => (
            <button type="button" onClick={() => jump(child)}>
              ↳ {loadedSession(data(), child)?.title || ctx.t("agent.child")}
            </button>
          )}
        </For>
        <small>
          {[
            run()?.model ?? props.row.model?.modelID,
            run()?.tokens && ctx.t("agent.tokens", { count: run()?.tokens ?? 0 }),
            run()?.cost && `$${run()?.cost.toFixed(3)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
        <footer>
          <ui.Button
            size="small"
            variant="ghost"
            onClick={() => {
              close()
              void d.showChanges({ sessionID: id(), working: true })
            }}
          >
            {ctx.t("changes")}
          </ui.Button>
          <ui.Button size="small" variant="neutral" onClick={() => jump(waiting() ? (request() ?? id()) : id())}>
            {ctx.t(waiting() ? "agent.request" : "agent.open")}
          </ui.Button>
        </footer>
      </div>
    )
  }
  ctx.add(Slot, {
    at: "window.bottom",
    render: () => (
      <Show when={selected()} keyed>
        {(target) => (
          <Show when={d.sessionsById().get(target.id)}>{(row) => <Panel row={row()} anchor={target.anchor} />}</Show>
        )}
      </Show>
    ),
  })
  return { runs, hover, leave, pin, close, mode }
}
