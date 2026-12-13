import type { ServerRef, SessionRef } from "@opencode/plugin/gui"
import { ComposerPill } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createEffect, createSignal, onCleanup, untrack } from "solid-js"
import type { PrRef } from "../../changes-panel/pr-ref"
import type { PrTarget } from "../../pr-panel/types"
import type { AgentPr, BranchPullRequest } from "../../rpc/github-types"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"
import { SERVER } from "../plugin-context"
import type { SessionRow } from "../session-types"

// An agent's PR offer older than this is no longer opened or offered, e.g. for a session first visited weeks later.
const AGENT_PR_FRESH_MS = 7 * 24 * 60 * 60_000

const AGENT_PRS_HANDLED_KEPT = 2_000

export type AgentOffersDeps = {
  agentTabId: (pr: { repo: string; number: number }) => string
  agentTabOf: (id: string) => { repo: string; number: number } | undefined
  branchPr: (directory: string) => BranchPullRequest | undefined
  ctx: GuiContext
  gitRpc: () => LoomClient | undefined
  isPr: (a: PrRef, b: PrRef) => boolean
  prPanel: {
    View: (props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }) => JSX.Element
    panelKey: string
  }
  prTargetOf: (
    sessionID: string,
  ) => { readonly session: string; readonly repo: string; readonly number: number } | undefined
  server: () => ServerRef | undefined
  sessionsById: Accessor<Map<string, SessionRow>>
  setPrTarget: (session: string, target: { repo: string; number: number }) => void
  stores: GuiStores
}

export function createAgentOffers(deps: AgentOffersDeps) {
  const {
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
  } = deps
  // Pull requests the agent created or showed, by session, oldest first: from the live event or, for what a window
  // missed, from the server. Each offer is pending until a window opens it, the pill is used, or it's dropped.
  const [agentOffers, setAgentOffers] = createSignal<Record<string, AgentPr[]>>({})
  const addAgentOffers = (offers: Record<string, AgentPr[]>) =>
    setAgentOffers((known) => {
      const next = { ...known }
      for (const [sessionID, incoming] of Object.entries(offers)) {
        let list = next[sessionID] ?? []
        for (const offer of incoming) {
          const earlier = list.find((item) => isPr(item, offer))
          if (earlier && earlier.at >= offer.at) continue
          list = [...list.filter((item) => !isPr(item, offer)), offer]
        }
        next[sessionID] = list.sort((a, b) => a.at - b.at)
      }
      return next
    })
  const isHandled = (sessionID: string, at: number) =>
    stores.agentPrsHandled.value.list.some((entry) => entry.session === sessionID && entry.at === at)
  // Entries are kept as long as their offer could still be pending, so a dealt-with PR never comes back.
  const markHandled = (sessionID: string, offers: readonly AgentPr[]) => {
    if (offers.length === 0) return
    stores.agentPrsHandled.update((draft) => {
      const cutoff = Date.now() - AGENT_PR_FRESH_MS
      const kept = draft.list.filter((entry) => entry.at >= cutoff)
      draft.list.splice(0, draft.list.length, ...kept)
      for (const offer of offers) {
        if (!draft.list.some((entry) => entry.session === sessionID && entry.at === offer.at))
          draft.list.push({ session: sessionID, at: offer.at })
      }
      if (draft.list.length > AGENT_PRS_HANDLED_KEPT) draft.list.splice(0, draft.list.length - AGENT_PRS_HANDLED_KEPT)
      return undefined
    })
  }
  const pendingOffers = (sessionID: string) =>
    (agentOffers()[sessionID] ?? []).filter(
      (offer) => !isHandled(sessionID, offer.at) && Date.now() - offer.at < AGENT_PR_FRESH_MS,
    )
  // Shows the PR in a selected tab: the session's own PR tab when that tab is closed or empty, a tab of its own beside
  // it otherwise, or the tab that already has it.
  // Layout writes can land after the next read (a session not mounted yet applies them later), so tabs this window
  // just added count as open for a moment.
  const justAdded = new Map<string, number>()
  const tabOpen = (key: string, session: SessionRef) =>
    ctx.layout.state(key, session) !== "closed" || Date.now() - (justAdded.get(`${session.id}\n${key}`) ?? 0) < 5_000
  const showAgentPr = (session: SessionRef, offer: AgentPr) => {
    markHandled(
      session.id,
      pendingOffers(session.id).filter((item) => isPr(item, offer)),
    )
    showPrTab(session, offer)
  }
  // The queue keeps the branch tab free even if that branch's PR hasn't loaded yet.
  const showPrTab = (session: SessionRef, offer: PrRef, origin: "agent" | "link" | "queue" = "agent") => {
    const directory = sessionsById().get(session.id)?.directory
    const target = prTargetOf(session.id) ?? (directory ? branchPr(directory) : undefined)
    const keepOwn = origin === "link" || tabOpen(prPanel.panelKey, session)
    const ownKey = `${ctx.id}:${agentTabId(offer)}`
    // GitHub ignores case in repo names, so a tab for the PR under other casing counts as its tab.
    const storedId = ctx.layout.stored(session).find((id) => {
      const pr = agentTabOf(id)
      return !!pr && isPr(pr, offer)
    })
    const existing = storedId ? `${ctx.id}:${storedId}` : tabOpen(ownKey, session) ? ownKey : undefined
    let key = keepOwn && target && isPr(target, offer) ? prPanel.panelKey : existing
    if (!key) {
      key = origin === "queue" || (target && keepOwn) ? ownKey : prPanel.panelKey
      if (key === prPanel.panelKey) setPrTarget(session.id, { repo: offer.repo, number: offer.number })
      justAdded.set(`${session.id}\n${key}`, Date.now())
    }
    // Only an explicit request from the panel should move a narrow screen away from the conversation.
    ctx.layout.open(key, session, { tab: "select", background: origin !== "queue" })
  }
  createEffect(() => {
    const rpc = gitRpc()
    if (!rpc) return
    onCleanup(
      rpc.events.on("openPr", (event) => {
        const { sessionID, ...offer } = event.data as AgentPr & { sessionID: string }
        addAgentOffers({ [sessionID]: [offer] })
      }),
    )
  })
  // Offers made while this window was closed, connecting, or without the session's tab; asked once per session for
  // each server connection.
  let offersClient: unknown
  const offersAsked = new Set<string>()
  createEffect(() => {
    const client = server()?.client
    const rpc = gitRpc()
    if (!client || !rpc) return
    if (client !== offersClient) {
      offersClient = client
      offersAsked.clear()
    }
    const ids = ctx.sessions
      .list()
      .filter((session) => session.server.id === SERVER && !offersAsked.has(session.id))
      .map((session) => session.id)
    if (ids.length === 0) return
    for (const id of ids) offersAsked.add(id)
    void (rpc.agentPrs({ sessionIDs: ids }) as Promise<{ prs: Record<string, AgentPr[]> }>)
      .then((result) => addAgentOffers(result.prs))
      .catch(() => ids.forEach((id) => offersAsked.delete(id)))
  })
  // Sessions with a tab here act on their pending offers: a PR the agent was asked to show, or one it created in
  // "open" mode, gets a PR tab; "suggest" leaves it to the pill; "off" drops it. A session without a tab waits until
  // it gets one, which is when the user goes to it.
  createEffect(() => {
    const mode = stores.agentPrs.value.mode
    // Until the layout is mounted and the session's location is known, every tab reads as closed, which would put
    // the PR over whatever the session's PR tab shows.
    if (!ctx.layout.ready()) return
    for (const session of ctx.sessions.list()) {
      if (session.server.id !== SERVER || !session.location) continue
      const pending = pendingOffers(session.id)
      if (pending.length === 0) continue
      untrack(() => {
        for (const offer of pending) {
          if (!offer.auto || mode === "open") showAgentPr(session, offer)
        }
        if (mode === "off") markHandled(session.id, pending)
      })
    }
  })
  ctx.add(ComposerPill, {
    id: "agent-pr",
    show: (input) => {
      if (stores.agentPrs.value.mode !== "suggest") return undefined
      const sessionID = input.session.id
      const offers = pendingOffers(sessionID).filter((offer) => offer.auto)
      const last = offers[offers.length - 1]
      if (!last) return undefined
      const show = (offer: AgentPr) => {
        const session = ctx.sessions
          .list()
          .find((item) => item.id === sessionID && item.server.id === SERVER && item.location)
        if (session && ctx.layout.ready()) showAgentPr(session, offer)
      }
      const single = offers.length === 1
      return {
        label: single
          ? ctx.t("agentPr.label", { number: last.number })
          : ctx.t("agentPr.labelMany", { count: offers.length }),
        icon: ctx.icons.pr,
        title: single
          ? ctx.t("agentPr.title", { repo: last.repo, number: last.number })
          : ctx.t("agentPr.titleMany", { count: offers.length }),
        rows: [
          ...offers.map((offer) => ({
            id: `show:${offer.at}`,
            label: single ? ctx.t("agentPr.show") : ctx.t("agentPr.showOne", { number: offer.number }),
            icon: ctx.icons.pr,
            ...(single ? {} : { detail: offer.repo }),
            run: () => show(offer),
          })),
          ...(single
            ? [
                {
                  id: "github",
                  label: ctx.t("agentPr.github"),
                  run: () => ctx.system.openExternal(`https://github.com/${last.repo}/pull/${last.number}`),
                },
              ]
            : [
                {
                  id: "show-all",
                  label: ctx.t("agentPr.showAll"),
                  run: () => offers.forEach(show),
                },
              ]),
          { id: "dismiss", label: ctx.t("agentPr.dismiss"), run: () => markHandled(sessionID, offers) },
        ],
      }
    },
  })
  return showPrTab
}
