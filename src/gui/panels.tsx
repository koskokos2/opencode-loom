import type { ServerRef } from "@opencode/plugin/gui"
import { Panel, type PanelTab } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createSignal, onCleanup, Show, untrack } from "solid-js"
import { prOfChangesTab, type PrRef } from "../changes-panel/pr-ref"
import type { FailureReport, FailureState } from "../git-recovery"
import { createPrPanel } from "../pr-panel"
import type { PromptKey, PromptVars } from "../prompts"
import type { Lane } from "../requests"
import type { SprintPullRequests } from "../rpc/linear-types"
import type { createChangesWiring } from "./changes/changes-wiring"
import type { createGitState } from "./git/git-state"
import type { createOpenInApp } from "./open-in-app"
import type { GuiContext, GuiStores, LoomClient } from "./plugin-context"
import type { LoadedPr } from "./pr-types"
import { createAgentOffers } from "./prs/agent-offers"
import type { createBranchPrs } from "./prs/branch-prs"
import { createPrChangesTab } from "./prs/pr-changes-tab"
import type { createPrDetails } from "./prs/pr-details"
import type { SessionRow } from "./session-types"

const PR_TABS_KEPT = 50

const PR_SEEN_KEPT = 100

const CONVO_READ_KEPT = 300

export type PanelsDeps = {
  branch: ReturnType<typeof createBranchPrs>["branch"]
  branchPr: ReturnType<typeof createBranchPrs>["branchPr"]
  checkoutBranch: (directory: string, name: string) => Promise<void>
  ctx: GuiContext
  dropPrEntries: ReturnType<typeof createBranchPrs>["dropPrEntries"]
  expandedPanels: ReturnType<typeof createChangesWiring>["expandedPanels"]
  fixFailure: (report: FailureReport, options?: { comment?: string; in?: string }) => Promise<void>
  gitChanges: ReturnType<typeof createChangesWiring>["gitChanges"]
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  gitRpc: () => LoomClient | undefined
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  isPr: ReturnType<typeof createPrDetails>["isPr"]
  loadBranchPrs: ReturnType<typeof createBranchPrs>["loadBranchPrs"]
  loadPrs: (lane?: Lane) => Promise<void>
  loadSprint: (force?: boolean, poll?: boolean, lane?: Lane) => Promise<void>
  openInAction: ReturnType<typeof createOpenInApp>["openInAction"]
  PolishField: ReturnType<typeof createChangesWiring>["PolishField"]
  prDetailsErrors: ReturnType<typeof createPrDetails>["prDetailsErrors"]
  prDetailsOf: ReturnType<typeof createPrDetails>["prDetailsOf"]
  prEntries: ReturnType<typeof createBranchPrs>["prEntries"]
  prompt: (key: PromptKey, vars?: PromptVars) => string
  prSourceKey: ReturnType<typeof createPrDetails>["prSourceKey"]
  prSources: ReturnType<typeof createPrDetails>["prSources"]
  prViews: ReturnType<typeof createChangesWiring>["prViews"]
  pull: (directory: string) => Promise<void>
  readPullRequest: ReturnType<typeof createPrDetails>["readPullRequest"]
  refreshPrDetails: ReturnType<typeof createPrDetails>["refreshPrDetails"]
  savedPrSource: ReturnType<typeof createPrDetails>["savedPrSource"]
  savePrDetails: ReturnType<typeof createPrDetails>["savePrDetails"]
  savePrSource: ReturnType<typeof createPrDetails>["savePrSource"]
  server: () => ServerRef | undefined
  sessionsById: Accessor<Map<string, SessionRow>>
  setBranchPrStatus: ReturnType<typeof createBranchPrs>["setBranchPrStatus"]
  setListedPrStatus: (target: LoadedPr, waiting: number) => void
  showPrChanges: ReturnType<typeof createChangesWiring>["showPrChanges"]
  sprint: Accessor<SprintPullRequests | undefined>
  stateSnapshot: (directory: string) => FailureState | undefined
  stores: GuiStores
}

export function createPanels(deps: PanelsDeps) {
  const {
    branch,
    branchPr,
    checkoutBranch,
    ctx,
    dropPrEntries,
    expandedPanels,
    fixFailure,
    gitChanges,
    gitDirectories,
    gitRpc,
    gitStates,
    isPr,
    loadBranchPrs,
    loadPrs,
    loadSprint,
    openInAction,
    PolishField,
    prDetailsErrors,
    prDetailsOf,
    prEntries,
    prompt,
    prSourceKey,
    prSources,
    prViews,
    pull,
    readPullRequest,
    refreshPrDetails,
    savedPrSource,
    savePrDetails,
    savePrSource,
    server,
    sessionsById,
    setBranchPrStatus,
    setListedPrStatus,
    showPrChanges,
    sprint,
    stateSnapshot,
    stores,
  } = deps

  // The host can dispose the stores before the tab unmounts during a plugin reload.
  const [changesActive, setChangesActive] = createSignal(!ctx.signal.aborted)
  const deactivateChanges = () => setChangesActive(false)
  ctx.signal.addEventListener("abort", deactivateChanges, { once: true })
  onCleanup(() => ctx.signal.removeEventListener("abort", deactivateChanges))

  const changesTab: PanelTab = {
    id: "changes",
    group: "changes",
    get title() {
      return ctx.t("changes.title")
    },
    closable: "compact",
  }
  const prChangesTabs = new Map<string, PanelTab>()
  const prChangesTab = (id: string, pr: PrRef) => {
    let tab = prChangesTabs.get(id)
    if (!tab) {
      tab = {
        id,
        get title() {
          return ctx.t("changes.prTitle", { number: pr.number })
        },
        closable: "compact",
      }
      prChangesTabs.set(id, tab)
    }
    return tab
  }
  const ChangesStatus = (props: { text: string; busy?: boolean; retry?: () => void }) => (
    <div class="wcp">
      <div class="wcp-empty wcp-empty-state">
        <Show when={props.busy} fallback={<span class="wcp-preview-error">{props.text}</span>}>
          <span class="wcp-loading">
            <span class="wts-spinner" aria-hidden="true" />
            {props.text}
          </span>
        </Show>
        <Show when={props.retry}>
          {(retry) => (
            <button type="button" class="wcp-empty-action" onClick={() => retry()()}>
              {ctx.t("changes.retry")}
            </button>
          )}
        </Show>
      </div>
    </div>
  )
  const PrChangesTab = createPrChangesTab({
    ChangesStatus,
    ctx,
    gitChanges,
    gitDirectories,
    gitRpc,
    prDetailsErrors,
    prDetailsOf,
    prSourceKey,
    prSources,
    refreshPrDetails,
    savedPrSource,
    savePrSource,
  })
  ctx.add(Panel, {
    id: "changes",
    region: "side",
    list: (input) => {
      const tabs: PanelTab[] = []
      for (const id of input.open) {
        if (id === "changes") tabs.push(changesTab)
        const pr = prOfChangesTab(id)
        if (pr) tabs.push(prChangesTab(id, pr))
      }
      return tabs
    },
    render: (props) => {
      const pr = untrack(() => prOfChangesTab(props.tab.id))
      return (
        <Show when={changesActive()}>
          {pr ? (
            <PrChangesTab
              sessionID={props.session.id}
              directory={props.session.directory}
              pr={pr}
              tabKey={`${ctx.id}:${props.tab.id}`}
            />
          ) : (
            <gitChanges.View sessionID={props.session.id} directory={props.session.directory} />
          )}
        </Show>
      )
    },
  })
  const setPrTarget = (session: string, target: { repo: string; number: number }) =>
    stores.prTabs.update((draft) => {
      const index = draft.list.findIndex((item) => item.session === session)
      if (index !== -1) draft.list.splice(index, 1)
      draft.list.push({ session, ...target })
      if (draft.list.length > PR_TABS_KEPT) draft.list.splice(0, draft.list.length - PR_TABS_KEPT)
      return undefined
    })
  const prTargetOf = (sessionID: string) => stores.prTabs.value.list.find((item) => item.session === sessionID)
  const prPanel = createPrPanel(ctx, {
    PolishField,
    prompt,
    snapshot: stateSnapshot,
    fixFailure: (report) => void fixFailure(report),
    exitFullWidth: (session) => expandedPanels.set(session, false),
    views: prViews,
    rpc: gitRpc,
    readPullRequest: (target, options) => {
      const rpc = gitRpc()
      return rpc ? readPullRequest(rpc, target, options) : Promise.reject(new Error("Not connected"))
    },
    targetOf: prTargetOf,
    branchPrOf: branchPr,
    branchOf: (directory) => branch(directory),
    checkoutBranch: (directory, name) => void checkoutBranch(directory, name),
    gitStateOf: (directory) => gitStates()[directory],
    pull: (directory) => void pull(directory),
    onStatus: (target, waiting) => {
      setBranchPrStatus(target, waiting)
      setListedPrStatus(target, waiting)
    },
    onReviewed: () => void loadPrs(),
    onReopened: () => {
      void loadBranchPrs(true)
      void loadPrs()
      if (sprint()) void loadSprint()
    },
    seenReady: () => stores.prSeen.ready(),
    seenOf: (key) => {
      const item = stores.prSeen.value.list.find((entry) => entry.key === key)
      return item ? { at: item.at, known: item.own } : undefined
    },
    setSeen: (key, seen) =>
      stores.prSeen.update((draft) => {
        const index = draft.list.findIndex((entry) => entry.key === key)
        if (index !== -1) draft.list.splice(index, 1)
        draft.list.push({ key, at: seen.at, own: [...seen.known] })
        if (draft.list.length > PR_SEEN_KEPT) draft.list.splice(0, draft.list.length - PR_SEEN_KEPT)
        return undefined
      }),
    convoReadOf: (key) => stores.convoRead.value.list.find((entry) => entry.key === key)?.read ?? [],
    convoReady: () => stores.convoRead.ready() && stores.convoUnread.ready() && stores.convoLatest.ready(),
    setConvoLatest: (key, at) => {
      const known = prEntries(stores.convoLatest.value.list, key)
      if (known.length === 1 && known[0]!.key === key && known[0]!.at === at) return
      stores.convoLatest.update((draft) => {
        dropPrEntries(draft.list, key)
        draft.list.push({ key, at })
        if (draft.list.length > PR_SEEN_KEPT) draft.list.splice(0, draft.list.length - PR_SEEN_KEPT)
        return undefined
      })
    },
    setConvoUnread: (key, count) => {
      const known = prEntries(stores.convoUnread.value.list, key)
      if (known.length === 0 ? count === 0 : known.length === 1 && known[0]!.key === key && known[0]!.count === count)
        return
      stores.convoUnread.update((draft) => {
        dropPrEntries(draft.list, key)
        if (count > 0) draft.list.push({ key, count })
        if (draft.list.length > PR_SEEN_KEPT) draft.list.splice(0, draft.list.length - PR_SEEN_KEPT)
        return undefined
      })
    },
    // Applied to the stored list rather than replacing it, so two panels on the same PR don't undo each other.
    changeConvoRead: (key, change) =>
      stores.convoRead.update((draft) => {
        const index = draft.list.findIndex((entry) => entry.key === key)
        const before = index === -1 ? [] : draft.list.splice(index, 1)[0]!.read
        const added = change.read ?? []
        const dropped = new Set([...(change.unread ?? []), ...added.map((entry) => entry.id)])
        const read = [...before.filter((entry) => !dropped.has(entry.id)), ...added]
          .map((entry) => ({ id: entry.id, at: entry.at }))
          .slice(-CONVO_READ_KEPT)
        if (read.length > 0) draft.list.push({ key, read })
        if (draft.list.length > PR_SEEN_KEPT) draft.list.splice(0, draft.list.length - PR_SEEN_KEPT)
        return undefined
      }),
    filesRail: {
      shown: () => stores.prFilesRail.value.shown,
      set: (shown) => stores.prFilesRail.set({ shown }),
    },
    mergeMethodOf: (repo) => stores.mergeMethods.value.list.find((item) => item.repo === repo)?.method,
    setMergeMethod: (repo, method) =>
      stores.mergeMethods.update((draft) => {
        const index = draft.list.findIndex((item) => item.repo === repo)
        if (index !== -1) draft.list.splice(index, 1)
        draft.list.push({ repo, method })
        return undefined
      }),
    updateMethodOf: (repo) => stores.updateMethods.value.list.find((item) => item.repo === repo)?.method,
    setUpdateMethod: (repo, method) =>
      stores.updateMethods.update((draft) => {
        const index = draft.list.findIndex((item) => item.repo === repo)
        if (index !== -1) draft.list.splice(index, 1)
        draft.list.push({ repo, method })
        return undefined
      }),
    openChanges: (sessionID, pr, path) => showPrChanges(sessionID, pr, path),
    refreshDetails: (pr) => prDetailsOf(pr) && savePrDetails(pr),
    openIn: openInAction,
    icons: {
      fold: ctx.icons.collapseV,
      pr: ctx.icons.pr,
      prClosed: ctx.icons.prClosed,
      prMerged: ctx.icons.prMerged,
      threads: ctx.icons.threads,
    },
  })
  // Besides the session's own PR tab ("pr"), a session can have a tab for each other PR the agent opened, keyed by
  // that PR, so a session that opened several shows them all.
  const AGENT_TAB = /^pr\/([\w.-]+)\/([\w.-]+)\/(\d+)$/
  // The repo keeps its case, since the PR panel keys read marks and seen comments by it as written.
  const agentTabId = (pr: { repo: string; number: number }) => `pr/${pr.repo}/${pr.number}`
  const agentTabOf = (id: string) => {
    const match = AGENT_TAB.exec(id)
    return match ? { repo: `${match[1]}/${match[2]}`, number: Number(match[3]) } : undefined
  }
  const agentTabs = new Map<string, PanelTab>()
  const agentTab = (id: string, pr: { repo: string; number: number }) => {
    let tab = agentTabs.get(id)
    if (!tab) {
      tab = {
        id,
        get title() {
          return ctx.t("pr.tabTitle", { number: pr.number })
        },
        closable: "compact",
      }
      agentTabs.set(id, tab)
    }
    return tab
  }
  ctx.add(Panel, {
    id: "pr",
    region: "side",
    list: (input) => {
      const tabs: PanelTab[] = []
      for (const id of input.open) {
        if (id === "pr") {
          const pr = prTargetOf(input.session.id) ?? branchPr(input.session.directory)
          tabs.push({
            id: "pr",
            group: "pr",
            title: pr ? ctx.t("pr.tabTitle", { number: pr.number }) : ctx.t("pr.title"),
            closable: "compact",
          })
          continue
        }
        const pr = agentTabOf(id)
        if (pr) tabs.push(agentTab(id, pr))
      }
      return tabs
    },
    render: (props) => {
      const pr = untrack(() => agentTabOf(props.tab.id))
      return pr ? (
        <prPanel.View
          sessionID={props.session.id}
          directory={props.session.directory}
          pr={pr}
          tabKey={`${ctx.id}:${agentTabId(pr)}`}
        />
      ) : (
        <prPanel.View sessionID={props.session.id} directory={props.session.directory} />
      )
    },
  })
  const showPrTab = createAgentOffers({
    agentTabId,
    agentTabOf,
    branchPr,
    ctx,
    gitRpc,
    isPr,
    prPanel,
    prTargetOf,
    server,
    sessionsById,
    setPrTarget,
    stores,
  })
  return { prPanel, prTargetOf, setPrTarget, showPrTab }
}
