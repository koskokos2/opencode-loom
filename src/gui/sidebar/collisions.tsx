import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { SERVER } from "../plugin-context"
import { loadedSession } from "../session-info"
import { basename } from "../paths"
import type { SidebarItemsDeps } from "./sidebar-items"
import { changedLines, overlaps, targets, type Edit } from "./edits"
import type { Notice } from "../dialog/inbox"

type Collision = ReturnType<typeof overlaps>[number]
export function createCollisions(d: SidebarItemsDeps) {
  const { ctx, ui } = d
  const [edits, setEdits] = createSignal<Edit[]>([])
  const server = () => ctx.servers.get(SERVER)
  createEffect(() => {
    const data = server()?.data
    if (!data) return
    const pending = new Map<string, { name: string; directory?: string; files?: string[] }>()
    const key = (call: { sessionID: string; id: string }) => JSON.stringify([call.sessionID, call.id])
    onCleanup(
      data.on("session.tool.input.started", ({ data: call }) => {
        if (!/^(edit|write|multiedit|patch|apply_patch)$/.test(call.name)) return
        pending.set(key(call), { name: call.name })
        if (pending.size > 200) pending.delete(pending.keys().next().value ?? "")
      }),
    )
    onCleanup(
      data.on("session.tool.called", (e) => {
        const call = pending.get(key(e.data))
        if (!call) return
        const dir = e.location?.directory ?? loadedSession(data, e.data.sessionID)?.location.directory
        if (!dir) return
        call.directory = dir
        call.files = targets(call.name, e.data.input, dir)
      }),
    )
    onCleanup(data.on("session.tool.failed", (e) => pending.delete(key(e.data))))
    onCleanup(
      data.on("session.tool.success", (e) => {
        const call = pending.get(key(e.data))
        pending.delete(key(e.data))
        if (!call?.directory || !call.files?.length || e.data.executed === false) return
        const directory = call.directory
        const id = data.session.root(e.data.sessionID)
        const diff = e.data.metadata?.diff
        const lines = call.files.length === 1 && typeof diff === "string" ? changedLines(diff) : []
        const batch = call.files.map((file) => ({ id, directory, file, at: e.created, lines }))
        setEdits((prev) => [...prev, ...batch].slice(-500))
      }),
    )
    onCleanup(() => setEdits([]))
  })
  const active = createMemo(() =>
    overlaps(
      edits().filter((e) => d.sessionsById().get(e.id)?.directory === e.directory),
      d.labelNow(),
    ),
  )
  const key = (item: Collision) => JSON.stringify([item.directory, item.file])
  const title = (item: Collision) =>
    ctx.t(item.shared.length ? "collision.lines" : "collision.title", { file: item.file })
  const names = (item: Collision) => item.rows.map((r) => d.sessionsById().get(r.id)?.title).join(" · ")
  function compare(item: Collision) {
    ctx.dialogs.open((handle) => {
      function Side(props: { edit: Edit }) {
        const session = () => d.sessionsById().get(props.edit.id)
        const [patch, setPatch] = createSignal("")
        const unavailable = ctx.t("collision.unavailable")
        const client = server()?.client
        if (client)
          void client.session.diff({ sessionID: props.edit.id, context: 3 }).then(
            (diffs) => {
              setPatch(diffs.find((diff) => !diff.more && diff.file === item.file)?.patch || unavailable)
            },
            () => setPatch(unavailable),
          )
        else setPatch(unavailable)
        return (
          <Show when={session()}>
            {(row) => (
              <section>
                <ui.Button
                  variant="ghost"
                  onClick={() => {
                    handle.close()
                    d.openSession(row().id)
                  }}
                >
                  {row().title}
                </ui.Button>
                <ui.Button
                  variant="ghost"
                  onClick={() => {
                    handle.close()
                    d.move(row())
                  }}
                >
                  {ctx.t("move")}
                </ui.Button>
                <pre class="wts-git-log">
                  <Show when={!patch()}>
                    <span class="wts-spinner" aria-hidden="true" />{" "}
                  </Show>
                  {patch() || ctx.t("activity.loading")}
                </pre>
              </section>
            )}
          </Show>
        )
      }
      return (
        <ui.Dialog title={ctx.t("collision.compare")} description={`${basename(item.directory)} · ${item.file}`}>
          <div class="wts-backup wts-since">
            <Show when={item.shared.length}>
              <strong>
                {ctx.t("collision.shared")} {item.shared.slice(0, 20).join(", ")}
              </strong>
            </Show>
            <p>{ctx.t("collision.explain")}</p>
            <For each={item.rows}>{(edit) => <Side edit={edit} />}</For>
            <ui.Button
              variant="ghost"
              onClick={() => {
                handle.close()
                void d.showChanges({ directory: item.directory, working: true })
              }}
            >
              {ctx.t("changes")}
            </ui.Button>
          </div>
        </ui.Dialog>
      )
    })
  }
  let warned = new Set<string>()
  createEffect(() => {
    const current = active()
    const first = current.find((item) => !warned.has(key(item)))
    warned = new Set(current.map(key))
    if (first)
      ctx.toast.show({
        title: title(first),
        description: names(first),
        actions: [{ label: ctx.t("collision.compare"), run: () => compare(first) }],
      })
  })
  const notices = (): Notice[] =>
    active().map((item) => ({
      key: `collision:${key(item)}`,
      version: JSON.stringify(item.rows.map((r) => [r.id, r.at])),
      group: "needs",
      title: title(item),
      detail: `${basename(item.directory)} · ${names(item)}`,
      open: () => compare(item),
    }))
  function Warning(props: { directory: string; onPick?: () => void }) {
    return (
      <Show when={active().find((item) => item.directory === props.directory)}>
        {(item) => (
          <button
            type="button"
            class="wts-collision"
            title={title(item())}
            aria-label={title(item())}
            onClick={() => {
              props.onPick?.()
              compare(item())
            }}
          >
            ⚠
          </button>
        )}
      </Show>
    )
  }
  return { Warning, notices, hasOverlap: (directory: string) => active().some((item) => item.directory === directory) }
}
