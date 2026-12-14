import { Command } from "@opencode/plugin/gui"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Accessor } from "solid-js"
import type { BranchPullRequest, PullRequest } from "../../rpc/github-types"
import type { SprintPullRequests } from "../../rpc/linear-types"
import type { SessionTextResult } from "../../rpc/session-types"
import { loomRpc } from "../../rpc-client"
import { basename } from "../paths"
import type { MenuEntry } from "../menu-types"
import type { createFolderMenu } from "../groups/folder-menu"
import type { createQueries } from "./queries"
import type { createInbox, Workspace } from "./inbox"
import type { MessageSearchDeps } from "./message-search"
import { paletteQuery, type SearchFields } from "./palette-query"

type Deps = Workspace &
  Pick<MessageSearchDeps, "sessionMenu" | "sessionsById" | "projects"> &
  Pick<ReturnType<typeof createQueries>, "dialogQuery" | "setDialogQuery"> & {
    inbox: ReturnType<typeof createInbox>
    folderMenu: ReturnType<typeof createFolderMenu>["folderMenu"]
    gitActivity: (directory: string) => void
    showMessageSearch: (text?: string) => void
    pull: (directory: string) => Promise<void>
    push: (directory: string) => void
    switchBranch: (directory: string) => Promise<void>
    sprint: Accessor<SprintPullRequests | undefined>
    hiddenTeamKeys: Accessor<Set<string>>
    prSegments: Accessor<readonly string[]>
    checkLinear: () => void
    loadSprint: (force: boolean, poll: boolean, lane: "background") => Promise<void>
  }
type Result = SearchFields & { open: () => void; menu?: () => MenuEntry[] }

export function createPalette(d: Deps) {
  const { ctx } = d
  const close = () => d.currentDialog()?.close()
  function start(commands: boolean) {
    close()
    d.openDialog("all")
    if (commands) d.setDialogQuery("> ")
  }
  for (const commands of [false, true])
    ctx.add(Command, (): Command => ({
      id: commands ? "loom-commands" : "loom-search",
      title: ctx.t(commands ? "palette.commands" : "palette.title"),
      group: ctx.t("title"),
      section: "navigation",
      run: () => start(commands),
    }))
  const since = (directory: string, id = "") => ({
    label: ctx.t("since.title"),
    run: () => d.inbox.checkpoints.open({ directory, id }),
  })
  function directoryMetadata() {
    const projects = new Map(
      d.projects().flatMap((project) => project.directories.map((directory) => [directory, project.name] as const)),
    )
    const repos = new Map(
      Object.entries(d.prs()?.folders ?? {}).flatMap(([repo, folders]) =>
        folders.map((folder) => [folder, repo] as const),
      ),
    )
    return (directory: string) => {
      const state = d.gitStates()[directory]
      return {
        repo: [projects.get(directory), repos.get(directory), basename(directory)].filter(Boolean).join(" "),
        branch: state?.branch,
      }
    }
  }
  function local() {
    const list = d.prs()
    const dirs = d.gitDirectories()
    const metadata = directoryMetadata()
    const hidden = new Set(d.stores.folders.value.hidden)
    const sessions: Result[] = [...d.sessionsById().values()]
      .filter((row) => !hidden.has(row.directory))
      .sort((a, b) => b.updated - a.updated)
      .map((row) => ({
        ...metadata(row.directory),
        title: row.title || ctx.t("untitled"),
        detail: basename(row.directory),
        session: d.stripKindOf(row),
        open: () => d.openSession(row.id),
        menu: () => [since(row.directory, row.id), ...d.sessionMenu(row)],
      }))
    const folders: Result[] = dirs.map((directory) => {
      const state = d.gitStates()[directory]
      return {
        ...metadata(directory),
        title: basename(directory),
        changes: state?.changes,
        unpushed: state?.ahead,
        detail: [
          state?.branch,
          state?.changes ? ctx.t("git.changes", { count: state.changes }) : "",
          state?.ahead ? ctx.t("inbox.push", { count: state.ahead }) : "",
        ]
          .filter(Boolean)
          .join(" · "),
        open: () => void d.showChanges({ directory, working: true }),
        menu: () => [since(directory), ...d.folderMenu(directory)],
      }
    })
    const requests: Result[] = []
    const seen = new Set<string>()
    function add(pr: BranchPullRequest, open: () => void, directory: string | undefined, row?: PullRequest) {
      const key = `${pr.repo.toLowerCase()}#${pr.number}`
      if (seen.has(key)) return
      seen.add(key)
      requests.push({
        title: `#${pr.number} · ${pr.title}`,
        repo: pr.repo,
        branch: pr.branch,
        number: pr.number,
        detail: [pr.repo, pr.branch, ...d.prFacts(pr).map((f) => f.label)].join(" · "),
        people: [...(row?.reviewers ?? []), ...(row?.author ? [row.author] : [])],
        failed: pr.checks === "FAILURE" || pr.checks === "ERROR",
        ready: d.prReadiness(pr) === "ready",
        open,
        menu: () => [
          {
            label: ctx.t("since.title"),
            run: () =>
              d.inbox.checkpoints.openReview(directory ?? "", {
                pr: { ...pr, headSha: pr.headSha ?? row?.headSha },
                open,
                count: row?.comments,
              }),
          },
          { label: ctx.t("agentPr.github"), run: () => ctx.system.openExternal(pr.url) },
        ],
      })
    }
    const issues: Result[] = []
    const listed = [...(list?.prs ?? []), ...(list?.requested ?? [])]
    if (d.stores.sprintPrs.value.shown)
      for (const ticket of d.sprint()?.tickets ?? []) {
        if (d.hiddenTeamKeys().has(ticket.team)) continue
        listed.push(...ticket.prs.filter((pr) => pr.state === "open"))
        issues.push({
          title: `${ticket.id} · ${ticket.title}`,
          repo: ticket.prs.map((pr) => pr.repo).join(" "),
          detail: [ticket.status, ticket.assignee].filter(Boolean).join(" · "),
          people: ticket.assignee ? [ticket.assignee] : [],
          open: () => ctx.system.openExternal(ticket.url),
          menu: () =>
            ticket.prs.map((pr) => ({ label: `${pr.repo} #${pr.number}`, run: () => ctx.system.openExternal(pr.url) })),
        })
      }
    for (const row of listed) {
      const { directory, pr } = d.listedBranchPr(row)
      add(
        pr,
        () => void d.openListed(row),
        directory ?? list?.folders[row.repo]?.[0] ?? d.sprint()?.folders[row.repo]?.[0],
        row,
      )
    }
    for (const directory of dirs) {
      const pr = d.branchPr(directory)
      if (pr) add(pr, () => void d.openFolderPr(directory, pr), directory)
    }
    return { sessions, folders, requests, issues }
  }
  function actions(): Result[] {
    const result: Result[] = [
      { title: ctx.t("inbox.open"), open: () => d.openDialog("active") },
      { title: ctx.t("inbox.next"), open: d.inbox.next },
      { title: ctx.t("since.title"), open: () => d.inbox.checkpoints.open() },
      { title: ctx.t("command.searchMessages"), open: () => d.showMessageSearch() },
      { title: ctx.t("newSession"), open: () => d.openDialog("new") },
    ]
    const metadata = directoryMetadata()
    const current = ctx.sessions.current()?.directory
    for (const directory of [...d.gitDirectories()].sort((a, b) => Number(b === current) - Number(a === current))) {
      const state = d.gitStates()[directory]
      if (!state) continue
      const action = (title: string, run: (path: string) => void) =>
        result.push({
          title: `${title} · ${basename(directory)}`,
          detail: state.branch,
          ...metadata(directory),
          changes: state.changes,
          unpushed: state.ahead,
          open: () => run(directory),
        })
      if (state.upstream) action(ctx.t("git.pull"), (path) => void d.pull(path))
      if (state.ahead) action(ctx.t("git.push"), d.push)
      action(ctx.t("git.switch"), (path) => void d.switchBranch(path))
      action(ctx.t("activity.title"), d.gitActivity)
      action(ctx.t("changes"), (path) => void d.showChanges({ directory: path, working: true }))
    }
    result.push(
      { title: ctx.t("palette.switchSession"), open: () => d.openDialog("all") },
      { title: ctx.t("command.reviewPr"), open: () => d.openDialog("prs") },
    )
    return result
  }
  let lastSprint = 0
  return function Palette() {
    const query = createMemo(() => paletteQuery(d.dialogQuery()))
    const historyText = createMemo(() => query().history)
    const [history, setHistory] = createSignal<SessionTextResult[]>([])
    const commandMode = createMemo(() => query().commands)
    const rows = createMemo(() => (commandMode() ? undefined : local()))
    const commands = createMemo(() => (commandMode() ? actions() : []))
    createEffect(() => {
      const text = historyText()
      setHistory([])
      if (text.length < 2) return
      const controller = new AbortController()
      const timer = setTimeout(() => {
        void loomRpc(d.server()?.client)
          ?.sessionTextSearch({ query: text, scope: "all" }, { signal: controller.signal })
          .then((value) => {
            if (!controller.signal.aborted)
              setHistory(
                value.results.filter((item) => item.matches.some((match) => match.kind !== "title")).slice(0, 6),
              )
          })
          .catch(() => undefined)
      }, 300)
      onCleanup(() => {
        clearTimeout(timer)
        controller.abort()
      })
    })
    createEffect(() => {
      if (!query().sprint || !d.stores.sprintPrs.value.shown) return
      const ready = d.prSegments().includes("sprint")
      const timer = setTimeout(() => {
        if (!ready) return d.checkLinear()
        if (Date.now() - lastSprint < 60_000) return
        lastSprint = Date.now()
        void d.loadSprint(false, false, "background")
      }, 400)
      onCleanup(() => clearTimeout(timer))
    })
    const matches = createMemo(() => {
      const groups: [string, Result[]][] = [
        [ctx.t("palette.sessions"), rows()?.sessions ?? []],
        [ctx.t("palette.folders"), rows()?.folders ?? []],
        [ctx.t("dialog.prs"), rows()?.requests ?? []],
        [ctx.t("palette.linear"), rows()?.issues ?? []],
        [ctx.t("palette.commands"), commands()],
      ]
      return groups
        .map(([label, items]) => ({ label, items: items.filter(query().matches) }))
        .filter((group) => group.items.length)
    })
    function Row(props: { item: Result }) {
      return (
        <button
          type="button"
          class="wts-row wts-palette-row"
          onContextMenu={(e) => {
            const entries = props.item.menu?.()
            if (entries?.length) d.openMenu(e, entries)
          }}
          onClick={() => {
            const item = props.item
            close()
            item.open()
          }}
        >
          <span class="wts-notice-body">
            <strong>{props.item.title}</strong>
            <small>{props.item.detail}</small>
          </span>
        </button>
      )
    }
    return (
      <div class="wts-list wts-active-list wts-palette">
        <For each={matches()}>
          {(group) => (
            <>
              <div class="wts-inbox-heading">
                {group.label} · {group.items.length}
              </div>
              <For each={group.items}>{(item) => <Row item={item} />}</For>
            </>
          )}
        </For>
        <Show when={!matches().length && !history().length}>
          <p class="wts-muted">
            {ctx.t("empty")} · {ctx.t("palette.filters")}
          </p>
        </Show>
        <Show when={historyText()}>
          <div class="wts-inbox-heading">{ctx.t("dialog.messages")}</div>
          <For each={history()}>
            {(item) => (
              <Row
                item={{
                  title: item.title,
                  detail: item.matches.find((m) => m.kind !== "title")?.text,
                  open: () => d.openSession(item.sessionID),
                }}
              />
            )}
          </For>
          <button type="button" class="wts-row wts-palette-row" onClick={() => d.showMessageSearch(historyText())}>
            {ctx.t("palette.jump", { text: historyText() })}
          </button>
        </Show>
      </div>
    )
  }
}
