import type { Ui } from "@opencode/plugin/gui"
import { MenuItem, Panel, type PanelTab } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { createMemo, Show } from "solid-js"
import type { Lane } from "../../requests"
import type { PullRequests } from "../../rpc/github-types"
import type { SprintPullRequests } from "../../rpc/linear-types"
import type { createChangesWiring } from "../changes/changes-wiring"
import type { createContextMenu } from "../context-menu"
import type { createPopup } from "../dialog/popup"
import type { createLinearAccount } from "../linear/linear-account"
import type { createPanels } from "../panels"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"
import type { PrView } from "../pr-types"
import type { createReviewFlow } from "../review/review-flow"
import type { createActivity } from "../sidebar/activity"
import type { createSessionTabs } from "../sidebar/session-tabs"
import type { createBranchPrs } from "./branch-prs"
import type { createPrDetails } from "./pr-details"
import type { createPrLinks } from "./pr-links"
import { createPrList } from "./pr-list"
import type { PrLoads } from "./pr-loads"
import { createPrQueue } from "./pr-queue"
import { createRefreshButton } from "./refresh-button"
import type { createSprintPolling } from "./sprint-polling"

export type PrQueuePanelDeps = {
  ClearSearch: ReturnType<typeof createReviewFlow>["ClearSearch"]
  ctx: GuiContext
  currentDialog: ReturnType<typeof createPopup>["currentDialog"]
  EmptyState: ReturnType<typeof createReviewFlow>["EmptyState"]
  gitRpc: () => LoomClient | undefined
  hiddenTeamKeys: ReturnType<typeof createLinearAccount>["hiddenTeamKeys"]
  isPr: ReturnType<typeof createPrDetails>["isPr"]
  labelNow: ReturnType<typeof createActivity>["labelNow"]
  linearSignIn: ReturnType<typeof createLinearAccount>["linearSignIn"]
  LinearSignInControl: ReturnType<typeof createLinearAccount>["LinearSignInControl"]
  linkBusy: ReturnType<typeof createPrLinks>["linkBusy"]
  linkItem: ReturnType<typeof createPrLinks>["linkItem"]
  linkLoading: ReturnType<typeof createPrLinks>["linkLoading"]
  listedBranchPr: ReturnType<typeof createPrLinks>["listedBranchPr"]
  loadPrs: (lane?: Lane) => Promise<void>
  loads: PrLoads
  loadSprint: ReturnType<typeof createSprintPolling>["loadSprint"]
  openMenu: ReturnType<typeof createContextMenu>["openMenu"]
  openPr: ReturnType<typeof createPrLinks>["openPr"]
  openRequestedPr: ReturnType<typeof createPrLinks>["openRequestedPr"]
  pastedLink: ReturnType<typeof createPrLinks>["pastedLink"]
  prFacts: ReturnType<typeof createBranchPrs>["prFacts"]
  prLink: ReturnType<typeof createPrLinks>["prLink"]
  PrMark: ReturnType<typeof createReviewFlow>["PrMark"]
  prPanel: ReturnType<typeof createPanels>["prPanel"]
  prQuery: Accessor<string>
  prReadiness: ReturnType<typeof createBranchPrs>["prReadiness"]
  prs: Accessor<PullRequests | undefined>
  prSegments: ReturnType<typeof createLinearAccount>["prSegments"]
  prsLoadedAt: Accessor<number>
  prsRefreshError: Accessor<string | undefined>
  prSummary: ReturnType<typeof createBranchPrs>["prSummary"]
  PrTooltip: ReturnType<typeof createBranchPrs>["PrTooltip"]
  PrUpdated: ReturnType<typeof createReviewFlow>["PrUpdated"]
  prView: ReturnType<typeof createLinearAccount>["prView"]
  queueViews: ReturnType<typeof createChangesWiring>["queueViews"]
  RemoteLinkRow: ReturnType<typeof createPrLinks>["RemoteLinkRow"]
  reviewLink: ReturnType<typeof createPrLinks>["reviewLink"]
  ReviewPrMark: ReturnType<typeof createReviewFlow>["ReviewPrMark"]
  setPrFilter: Setter<PrView>
  setPrQuery: Setter<string>
  showPrTab: ReturnType<typeof createPanels>["showPrTab"]
  sprint: Accessor<SprintPullRequests | undefined>
  sprintLoadedAt: Accessor<number>
  sprintRefreshError: Accessor<string | undefined>
  stores: GuiStores
  stripPrs: ReturnType<typeof createSessionTabs>["stripPrs"]
  ui: Ui
  watchPrLists: ReturnType<typeof createSprintPolling>["watchPrLists"]
}

export function createPrQueuePanel(deps: PrQueuePanelDeps) {
  const {
    ClearSearch,
    ctx,
    currentDialog,
    EmptyState,
    gitRpc,
    hiddenTeamKeys,
    isPr,
    labelNow,
    linearSignIn,
    LinearSignInControl,
    linkBusy,
    linkItem,
    linkLoading,
    listedBranchPr,
    loadPrs,
    loads,
    loadSprint,
    openMenu,
    openPr,
    openRequestedPr,
    pastedLink,
    prFacts,
    prLink,
    PrMark,
    prPanel,
    prQuery,
    prReadiness,
    prs,
    prSegments,
    prsLoadedAt,
    prsRefreshError,
    prSummary,
    PrTooltip,
    PrUpdated,
    prView,
    queueViews,
    RemoteLinkRow,
    reviewLink,
    ReviewPrMark,
    setPrFilter,
    setPrQuery,
    showPrTab,
    sprint,
    sprintLoadedAt,
    sprintRefreshError,
    stores,
    stripPrs,
    ui,
    watchPrLists,
  } = deps
  const { prsLoading, sprintLoading } = loads
  const RefreshButton = createRefreshButton({ ctx, loads, sprint, ui })
  const sprintTickets = createMemo(() => {
    const loaded = sprint()
    return (loaded?.status === "ok" ? loaded.tickets : []).filter((ticket) => !hiddenTeamKeys().has(ticket.team))
  })
  const queueKey = `${ctx.id}:prs`
  const queueTab: PanelTab = {
    id: "prs",
    group: "prs",
    closable: "compact",
    get title() {
      return ctx.t("prs.panel")
    },
  }
  const openQueue = () => {
    const session = ctx.sessions.current()
    if (!session) return
    currentDialog()?.close()
    ctx.layout.open(queueKey, session, { tab: "select" })
  }
  ctx.add(MenuItem, (): MenuItem => {
    const session = ctx.sessions.current()
    return {
      menu: "session.panel",
      id: "prs",
      title: ctx.t("prs.panel"),
      icon: ctx.icons.pr,
      opened: !!session && ctx.layout.state(queueKey, session) !== "closed",
      run: openQueue,
    }
  })
  const PrQueue = createPrQueue({
    ctx,
    gitRpc,
    isPr,
    LinearSignInControl,
    loadPrs,
    loadSprint,
    openMenu,
    prFacts,
    prLink,
    PrMark,
    prPanel,
    prReadiness,
    prs,
    prSegments,
    prsLoading,
    prsRefreshError,
    PrUpdated,
    queueKey,
    RefreshButton,
    queueViews,
    showPrTab,
    sprint,
    sprintLoading,
    sprintRefreshError,
    sprintTickets,
    stripPrs,
    ui,
    watchPrLists,
  })
  ctx.add(Panel, {
    id: "prs",
    region: "side",
    list: (input) => (input.open.includes("prs") ? [queueTab] : []),
    render: (props) => (
      <Show when={stores.prQueueViews.ready() && stores.prTabViews.ready() && props.session.id} keyed>
        {(id) => <PrQueue sessionID={id} directory={props.session.directory} />}
      </Show>
    ),
  })
  const PrList = createPrList({
    ClearSearch,
    ctx,
    EmptyState,
    hiddenTeamKeys,
    labelNow,
    linearSignIn,
    LinearSignInControl,
    linkBusy,
    linkItem,
    linkLoading,
    listedBranchPr,
    loadPrs,
    loadSprint,
    openMenu,
    openPr,
    openQueue,
    openRequestedPr,
    pastedLink,
    PrMark,
    prQuery,
    prs,
    prSegments,
    prsLoadedAt,
    prsLoading,
    prsRefreshError,
    prSummary,
    PrTooltip,
    PrUpdated,
    prView,
    RefreshButton,
    RemoteLinkRow,
    reviewLink,
    ReviewPrMark,
    setPrFilter,
    setPrQuery,
    sprint,
    sprintLoadedAt,
    sprintLoading,
    sprintRefreshError,
    sprintTickets,
    ui,
    watchPrLists,
  })
  return PrList
}
