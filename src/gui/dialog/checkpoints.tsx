import { Command } from "@opencode/plugin/gui"
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js"
import { loomRpc } from "../../rpc-client"
import type { ChangedFile, GitState } from "../../rpc/git-types"
import type { BranchPullRequest } from "../../rpc/github-types"
import { basename } from "../paths"
import { SERVER, type GuiStores, type LoomClient } from "../plugin-context"
import { serverError } from "../format"
import type { Workspace } from "./inbox"

type Point = GuiStores["checkpoints"]["value"]["list"][number]
type Visit = Pick<Point, "id" | "directory">
type Review = { pr: BranchPullRequest; open: () => void; count?: number }
function reviewPoint(visit: Visit, { pr, count }: Review): Point {
  return {
    ...visit,
    at: Date.now(),
    head: pr.headSha ?? "",
    branch: pr.branch,
    changes: 0,
    pr: `${pr.repo}#${pr.number}`,
    revision: pr.headSha ?? "",
    checks: pr.checks ?? "",
    review: pr.review ?? "",
    comments: count ?? -1,
    waiting: pr.waiting ?? 0,
  }
}
function snapshot(d: Workspace, visit: Visit, state: GitState): Point {
  const pr = state.branch === d.gitStates()[visit.directory]?.branch ? d.branchPr(visit.directory) : undefined
  return {
    ...visit,
    at: Date.now(),
    head: state.head ?? "",
    branch: state.branch ?? "",
    changes: state.changes,
    pr: pr ? `${pr.repo}#${pr.number}` : "",
    revision: pr?.headSha ?? "",
    checks: pr?.checks ?? "",
    review: pr?.review ?? "",
    comments: pr?.othersCommentedAt ?? 0,
    waiting: pr?.waiting ?? 0,
  }
}
function changes(d: Workspace, a: Point, b: Point) {
  const out: string[] = []
  const { ctx } = d
  const tests = d.runs[b.id]?.tests.filter((test) => test.at > a.at && test.at <= b.at)
  const edits = d.runs[b.id]?.reported.filter((file) => file.at > a.at && file.at <= b.at)
  if (edits?.length) out.push(ctx.t("since.agentFiles", { files: edits.map((file) => file.path).join(", ") }))
  if (tests?.length) out.push(ctx.t("agent.tests", { count: tests.length, failed: tests.filter((t) => !t.ok).length }))
  const delta = (label: string, from: string | number, to: string | number) => {
    if (from !== to) out.push(`${label} · ${from || "—"} → ${to || "—"}`)
  }
  if (a.branch !== b.branch) out.push(`${a.branch || a.head.slice(0, 7)} → ${b.branch || b.head.slice(0, 7)}`)
  if (b.pr && b.pr === a.pr) {
    if (a.revision && b.revision && a.revision !== b.revision)
      delta(ctx.t("since.changed"), a.revision.slice(0, 7), b.revision.slice(0, 7))
    delta(ctx.t("since.ci"), a.checks, b.checks)
    delta(ctx.t("since.review"), a.review, b.review)
    delta(ctx.t("since.threads"), a.waiting, b.waiting)
    if (b.id.startsWith("pr:")) {
      if (a.comments >= 0 && b.comments > a.comments)
        out.push(ctx.t("since.comments", { count: b.comments - a.comments }))
    } else if (b.comments > Math.max(a.comments, a.at)) out.push(ctx.t("since.feedback"))
  } else if (b.pr) out.push(b.pr)
  return out
}

async function compare(rpc: LoomClient, from: string, to: string, directory: string, signal: AbortSignal) {
  const [range, log] = await Promise.all([
    rpc.gitRangeFiles({ directory, from, to }, { signal }),
    rpc.gitCommits({ directory, baseSha: from, head: to }, { signal }),
  ])
  return { range, log }
}

export function createCheckpoints(d: Workspace) {
  const { ctx, stores } = d
  const ui = ctx.ui
  const store = stores.checkpoints
  function current(): Visit | undefined {
    const s = ctx.sessions.current()
    if (s?.server.id === SERVER && s.directory) return { directory: s.directory, id: s.id }
  }
  function save(point: Point) {
    if (!store.ready()) return
    const rest = store.value.list.filter(
      (p) => p.id !== point.id || (!point.id.startsWith("pr:") && p.directory !== point.directory),
    )
    store.set({ list: [point, ...rest].slice(0, 100) })
  }
  // A switch must never wait for Git or capture a later edit in the previous worktree.
  createEffect(
    on(
      () => ctx.sessions.current()?.visit,
      (_, __, previous: Visit | undefined) => {
        const state = previous && d.gitStates()[previous.directory]
        if (previous && state?.head) save(snapshot(d, previous, state))
        return current()
      },
    ),
  )
  const open = (visit = current(), review?: Review) => {
    d.currentDialog()?.close()
    ctx.dialogs.open((handle) => {
      const rpc = loomRpc(d.server()?.client)
      const controller = new AbortController()
      const { signal } = controller
      onCleanup(() => controller.abort())
      const [next, setNext] = createSignal<Point>()
      const [error, setError] = createSignal("")
      const [result, setResult] = createSignal<Awaited<ReturnType<typeof compare>>>()
      const saved = store.value.list
      const old =
        visit &&
        (review
          ? saved.find((p) => p.id === visit.id)
          : (saved.find((p) => p.directory === visit.directory && p.id === visit.id) ??
            saved.find((p) => !p.id.startsWith("pr:") && p.directory === visit.directory)))
      const seen = new Set([visit?.directory])
      const others = saved.filter((p) => {
        if (p.id.startsWith("pr:") || seen.has(p.directory) || !d.gitStates()[p.directory]) return false
        seen.add(p.directory)
        return true
      })
      const load = async () => {
        if (!visit) return
        const { directory } = visit
        const state = review
          ? undefined
          : (await rpc?.gitState({ directories: [directory], fresh: true }, { signal }))?.states[0]
        const point = review ? reviewPoint(visit, review) : state && snapshot(d, visit, state)
        if (!point) throw new Error(ctx.t("since.empty"))
        if (signal.aborted) return
        setNext(point)
        if (old?.head && point.head && old.head !== point.head) {
          if (!rpc || !directory) throw new Error(ctx.t("since.unavailable"))
          setResult(await compare(rpc, old.head, point.head, directory, signal))
        }
      }
      void load().catch((cause) => {
        if (!signal.aborted) setError(next() ? ctx.t("since.unavailable") : serverError(cause).message)
      })
      function File(props: { file: ChangedFile; from: string; to: string; directory: string }) {
        const [patch, setPatch] = createSignal("")
        const read = async () => {
          if (!rpc || patch()) return
          setPatch(ctx.t("activity.loading"))
          const { path, oldPath } = props.file
          try {
            const diff = await rpc.gitFileDiff(
              {
                directory: props.directory,
                path,
                oldPath,
                from: props.from,
                to: props.to,
                mode: "range",
                untracked: false,
              },
              { signal },
            )
            setPatch(diff.patch || ctx.t("since.noDiff"))
          } catch (cause) {
            setPatch(serverError(cause).message)
          }
        }
        return (
          <details
            onToggle={(event) => {
              if (event.currentTarget.open) void read()
            }}
          >
            <summary>
              {props.file.path}　+{props.file.stagedAdded} −{props.file.stagedDeleted}
            </summary>
            <pre class="wts-git-log">{patch()}</pre>
          </details>
        )
      }
      return (
        <ui.Dialog
          title={ctx.t("since.title")}
          description={
            visit
              ? [
                  review ? `${review.pr.repo} #${review.pr.number}` : basename(visit.directory),
                  old && new Date(old.at).toLocaleString(),
                ]
                  .filter(Boolean)
                  .join(" · ")
              : undefined
          }
          footer={
            <Show when={next()}>
              {(point) => (
                <>
                  <Show when={point().id && !review}>
                    <ui.Button
                      variant="ghost"
                      onClick={() => {
                        handle.close()
                        d.openSession(point().id)
                      }}
                    >
                      {ctx.t("since.resume")}
                    </ui.Button>
                  </Show>
                  <ui.Button
                    variant="submit"
                    disabled={!store.ready()}
                    onClick={() => {
                      save(point())
                      handle.close()
                    }}
                  >
                    {ctx.t("since.save")}
                  </ui.Button>
                </>
              )}
            </Show>
          }
        >
          <div class="wts-backup wts-since">
            <Show when={error()}>
              <p role="alert">{error()}</p>
            </Show>
            <Show when={visit && !error() && !next()}>{ctx.t("activity.loading")}</Show>
            <Show when={next()}>
              {(point) => (
                <>
                  <Show when={old} fallback={<p>{ctx.t("since.first")}</p>}>
                    {(prior) => (
                      <>
                        <Show when={prior().head && point().head}>
                          <p>
                            {prior().head.slice(0, 8)} → {point().head.slice(0, 8)}
                          </p>
                        </Show>
                        <Show
                          when={prior().head !== point().head && prior().head && point().head}
                          fallback={ctx.t(prior().head && point().head ? "since.same" : "since.unavailable")}
                        >
                          <Show when={result()} fallback={!error() && ctx.t("activity.loading")}>
                            {(diff) => (
                              <>
                                <Show
                                  when={diff().log.from === prior().head}
                                  fallback={<p>{ctx.t("since.history")}</p>}
                                >
                                  <h3>
                                    {ctx.t("since.commits")} · {diff().log.commits.length}
                                  </h3>
                                  <For each={diff().log.commits}>
                                    {(commit) => (
                                      <p>
                                        <code>{commit.sha.slice(0, 7)}</code> {commit.subject}
                                      </p>
                                    )}
                                  </For>
                                </Show>
                                <h3>{ctx.t("since.files", { count: diff().range.total })}</h3>
                                <For each={diff().range.files}>
                                  {(file) => (
                                    <File
                                      file={file}
                                      directory={point().directory}
                                      from={prior().head}
                                      to={point().head}
                                    />
                                  )}
                                </For>
                              </>
                            )}
                          </Show>
                        </Show>
                        <For each={changes(d, prior(), point())}>{(text) => <p>{text}</p>}</For>
                      </>
                    )}
                  </Show>
                  <Show when={review?.pr ?? d.branchPr(point().directory)}>
                    {(pr) => (
                      <ui.Button
                        variant="ghost"
                        onClick={() => {
                          handle.close()
                          if (review) return review.open()
                          void d.openFolderPr(point().directory, pr())
                        }}
                      >
                        #{pr().number} · {pr().title}
                      </ui.Button>
                    )}
                  </Show>
                  <Show when={!review}>
                    <ui.Button
                      variant="ghost"
                      onClick={() => {
                        handle.close()
                        void d.showChanges({ directory: point().directory, working: true })
                      }}
                    >
                      {ctx.t("since.working", { before: old?.changes ?? point().changes, after: point().changes })}
                    </ui.Button>
                  </Show>
                </>
              )}
            </Show>
            <Show when={!visit && !others.length}>{ctx.t("since.empty")}</Show>
            <Show when={others.length}>
              <h3>{ctx.t("since.other")}</h3>
              <For each={others}>
                {(p) => {
                  const state = d.gitStates()[p.directory]
                  if (!state) return
                  const point = snapshot(d, p, state)
                  const summary = [
                    p.head !== point.head && ctx.t("since.changed"),
                    ...changes(d, p, point),
                    p.changes !== point.changes && ctx.t("since.working", { before: p.changes, after: point.changes }),
                  ].filter(Boolean)
                  return (
                    <ui.Button
                      variant="ghost"
                      onClick={() => {
                        handle.close()
                        open({ directory: p.directory, id: p.id })
                      }}
                    >
                      {basename(p.directory)} · {summary.join(" · ") || new Date(p.at).toLocaleString()}
                    </ui.Button>
                  )
                }}
              </For>
            </Show>
          </div>
        </ui.Dialog>
      )
    })
  }
  ctx.add(Command, (): Command => ({
    id: "since",
    title: ctx.t("since.title"),
    group: ctx.t("title"),
    section: "navigation",
    run: () => open(),
  }))
  const openReview = (directory: string, review: Review) =>
    open({ directory, id: `pr:${review.pr.repo.toLowerCase()}#${review.pr.number}` }, review)
  return { open, openReview }
}
