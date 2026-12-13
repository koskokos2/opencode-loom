import type { Accessor, JSX } from "solid-js"
import { createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from "solid-js"
import { type PrRef, prRefKey } from "../../changes-panel/pr-ref"
import type { PrPreview } from "../../pr-panel/types"
import type { BranchPullRequest, PullRequestDetails } from "../../rpc/github-types"
import { basename } from "../paths"
import type { GuiContext, LoomClient } from "../plugin-context"

export type PrChangesTabDeps = {
  ChangesStatus: (props: { text: string; busy?: boolean; retry?: () => void }) => JSX.Element
  ctx: GuiContext
  gitChanges: {
    View: (props: {
      sessionID: string
      directory: string
      pr?: PrRef
      remote?: boolean
      offer?: { folder: string; use: () => void }
    }) => JSX.Element
    panelKey: string
  }
  gitDirectories: Accessor<string[]>
  gitRpc: () => LoomClient | undefined
  prDetailsErrors: Accessor<Record<string, string>>
  prDetailsOf: (pr: PrRef) => BranchPullRequest | undefined
  prSourceKey: (sessionID: string, pr: PrRef) => string
  prSources: (sessionDirectory: string, pr: PrPreview) => Promise<string[] | undefined>
  refreshPrDetails: (pr: PrRef, options?: { unlessFresh?: boolean }) => Promise<PullRequestDetails["pr"]>
  savedPrSource: (key: string) => string | undefined
  savePrSource: (key: string, directory: string) => void
}

export function createPrChangesTab(deps: PrChangesTabDeps) {
  const {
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
  } = deps
  // A PR's Changes tab: its details from GitHub, then the folder this session reads it from, or GitHub's patches.
  // The folder is picked once per session and kept: every clone shows the same diff, so moving between them gains
  // nothing. A folder that can no longer read the PR is replaced, and a tab on GitHub's diff moves to a clone once
  // one appears, while it's off screen or when asked, so it never changes under the person reading it.
  const PrChangesTab = (props: { sessionID: string; directory: string; pr: PrRef; tabKey: string }) => {
    const hasDetails = createMemo(() => !!prDetailsOf(props.pr))
    createEffect(() => {
      if (gitRpc()) untrack(() => void refreshPrDetails(props.pr, { unlessFresh: true }))
    })
    const key = () => prSourceKey(props.sessionID, props.pr)
    const saved = createMemo(() => savedPrSource(key()))
    const visible = createMemo(() => {
      const current = ctx.sessions.current()
      return !!current && current.id === props.sessionID && ctx.layout.state(props.tabKey, current) === "visible"
    })
    // A clone found while the tab shows GitHub's diff.
    const [clone, setClone] = createSignal<{ key: string; folder: string }>()
    // Sessions the tab has checked since it opened. Nothing has been read on the first check, so a clone found then is
    // used straight away.
    const opened = new Set<string>()
    createEffect(
      on([key, hasDetails, () => !!gitRpc(), gitDirectories, visible] as const, ([sourceKey, known, connected]) => {
        const pr = untrack(() => prDetailsOf(props.pr))
        if (!known || !connected || !pr) return
        let cancelled = false
        onCleanup(() => (cancelled = true))
        const sessionDirectory = untrack(() => props.directory)
        void prSources(sessionDirectory, pr).then((found) => {
          if (cancelled || !found) return
          const current = savedPrSource(sourceKey)
          const first = !opened.has(sourceKey)
          opened.add(sourceKey)
          if (current === undefined || (current === "" && first && found[0]))
            return savePrSource(sourceKey, found[0] ?? "")
          if (current === "") return setClone(found[0] ? { key: sourceKey, folder: found[0] } : undefined)
          setClone(undefined)
          if (found.includes(current)) return
          const next = found[0] ?? ""
          savePrSource(sourceKey, next)
          ctx.toast.show({
            title: ctx.t("changes.prSourceGone", { number: pr.number, folder: basename(current) }),
            description: next
              ? ctx.t("changes.prSourceNow", { folder: basename(next) })
              : ctx.t("changes.prSourceGitHub"),
          })
        })
      }),
    )
    const offer = () => {
      const found = clone()
      return found && found.key === key() && saved() === "" ? found : undefined
    }
    const useClone = () => {
      const found = offer()
      if (found) savePrSource(found.key, found.folder)
    }
    const clonePrompt = () => {
      const found = offer()
      return found && { folder: found.folder, use: useClone }
    }
    createEffect(() => {
      if (offer() && !visible()) untrack(useClone)
    })
    const shown = createMemo(
      () => {
        const directory = saved()
        return hasDetails() && directory !== undefined ? { directory, session: props.sessionID } : undefined
      },
      undefined,
      { equals: (a, b) => a?.directory === b?.directory && a?.session === b?.session },
    )
    const error = () => prDetailsErrors()[prRefKey(props.pr).toLowerCase()]
    return (
      <Show
        when={shown()}
        keyed
        fallback={
          <Show
            when={!hasDetails() && error()}
            fallback={<ChangesStatus busy text={ctx.t("changes.previewFetching", { number: props.pr.number })} />}
          >
            {(message) => (
              <ChangesStatus
                text={ctx.t("pr.failed", { message: message() })}
                retry={() => void refreshPrDetails(props.pr)}
              />
            )}
          </Show>
        }
      >
        {(found) => (
          <gitChanges.View
            sessionID={found.session}
            directory={found.directory || props.directory}
            pr={props.pr}
            remote={!found.directory}
            offer={clonePrompt()}
          />
        )}
      </Show>
    )
  }
  return PrChangesTab
}
