import type { Ui } from "@opencode/plugin/gui"
import type { JSX } from "solid-js"
import { createMemo, For, Show } from "solid-js"
import type { PrRef } from "../../changes-panel/pr-ref"
import { clusterByTicket, type QueueItem } from "../../pr-queue"
import type { BranchPullRequest } from "../../rpc/github-types"
import type { SprintTicket } from "../../rpc/linear-types"
import type { MenuEntry } from "../menu-types"
import type { GuiContext } from "../plugin-context"
import type { PrFact } from "../pr-types"

export type QueueCardDeps = {
  ctx: GuiContext
  openMenu: (event: MouseEvent, items: MenuEntry[]) => void
  prFacts: (pr: BranchPullRequest, directory?: string) => PrFact[]
  PrMark: (props: { pr: BranchPullRequest; reviewOnly?: boolean }) => JSX.Element
  PrUpdated: (props: { updated: number }) => JSX.Element
  ui: Ui
}

export type QueueCardsProps = {
  rows: readonly QueueItem[]
  selectedKey: string | undefined
  preview: (pr: PrRef) => void
  open: (pr: PrRef) => void
}

export function createQueueCards(deps: QueueCardDeps) {
  const { ctx, openMenu, prFacts, PrMark, PrUpdated, ui } = deps
  const TicketLine = (props: { ticket: SprintTicket }) => (
    <span class="wpq-ticket" title={`${props.ticket.id} ${props.ticket.title}`}>
      <span class="wpq-ticket-id">{props.ticket.id}</span> {props.ticket.title}
    </span>
  )
  const Card = (props: { row: QueueItem; grouped: boolean } & Omit<QueueCardsProps, "rows">) => {
    const { pr, directory, author, tickets, sources, updated } = props.row
    const facts = createMemo(() => prFacts(pr, directory))
    // Inside a group the group's header names the first ticket.
    const shownTickets = () => (props.grouped ? tickets.slice(1) : tickets)
    return (
      <button
        type="button"
        class="wpq-card"
        aria-pressed={props.selectedKey === props.row.key}
        onClick={() => props.preview(pr)}
        onContextMenu={(event) =>
          openMenu(event, [
            { label: ctx.t("prs.openTab"), run: () => props.open(pr) },
            { label: ctx.t("agentPr.github"), run: () => ctx.system.openExternal(pr.url) },
            ...tickets.map((ticket) => ({
              label: ctx.t("prs.openTicket", { id: ticket.id }),
              run: () => ctx.system.openExternal(ticket.url),
            })),
          ])
        }
      >
        <span class="wpq-line">
          <span class={`wts-pr-lead wts-branch-pr-${pr.state}`}>
            <PrMark pr={pr} reviewOnly={pr.byOthers} />
          </span>
          <span class="wpq-repo" title={pr.repo}>
            {pr.repo.split("/").pop()} #{pr.number}
          </span>
          <Show when={directory}>
            <ui.Icon name="folder" size="small" />
          </Show>
          <span class="wts-spacer" />
          <PrUpdated updated={updated} />
        </span>
        <span class="wpq-title">{pr.title}</span>
        <For each={shownTickets()}>{(ticket) => <TicketLine ticket={ticket} />}</For>
        <span class="wpq-meta">
          {[author ? `@${author}` : sources.has("mine") ? ctx.t("prs.mine") : "", pr.branch]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span class="wpq-facts">
          <Show when={sources.has("requested")}>
            <span data-tone="new">{ctx.t("prs.requested")}</span>
          </Show>
          <Show when={pr.state === "draft"}>
            <span>{ctx.t("prs.draft")}</span>
          </Show>
          <For each={facts()}>{(fact) => <span data-tone={fact.tone}>{fact.label}</span>}</For>
        </span>
      </button>
    )
  }
  /** The cards in order, with PRs that share a ticket gathered under one bracketed header. */
  const QueueCards = (props: QueueCardsProps) => {
    const clusters = createMemo(() => clusterByTicket(props.rows))
    return (
      <For each={clusters()}>
        {(cluster) => (
          <Show
            when={cluster.rows.length > 1 && cluster.ticket}
            fallback={
              <Card
                row={cluster.rows[0]}
                grouped={false}
                selectedKey={props.selectedKey}
                preview={props.preview}
                open={props.open}
              />
            }
          >
            {(ticket) => (
              <div class="wpq-ticket-group" role="group" aria-label={`${ticket().id} ${ticket().title}`}>
                <TicketLine ticket={ticket()} />
                <For each={cluster.rows}>
                  {(row) => (
                    <Card row={row} grouped selectedKey={props.selectedKey} preview={props.preview} open={props.open} />
                  )}
                </For>
              </div>
            )}
          </Show>
        )}
      </For>
    )
  }
  return QueueCards
}
