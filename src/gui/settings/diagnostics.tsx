import { createSignal, For, onCleanup, untrack } from "solid-js"
import { dependencies } from "../../../package.json"
import type { Scheduler } from "../../requests"
import type { GuiContext, LoomClient } from "../plugin-context"
import type { createSessionTabs } from "../sidebar/session-tabs"

export type DiagnosticsDeps = {
  ctx: GuiContext
  requests: Scheduler
  lastFetch: () => number
  tabStats: ReturnType<typeof createSessionTabs>["tabStats"]
  busyRoots: () => ReadonlySet<string>
  sessions: () => readonly unknown[] | undefined
  projects: () => readonly unknown[] | undefined
  gitDirectories: () => readonly string[]
  gitRpc: () => LoomClient | undefined
}

export function createDiagnostics({
  ctx,
  requests,
  lastFetch,
  tabStats,
  busyRoots,
  sessions,
  projects,
  gitDirectories,
  gitRpc,
}: DiagnosticsDeps) {
  const ui = ctx.ui
  const time = (at: number) => (at ? new Date(at).toISOString() : "—")
  const snapshot = () => {
    const stats = requests.stats()
    const info = requests.diagnostics()
    const tabs = tabStats()
    const sidebar =
      ctx.stores.left.value.mode === "off"
        ? "off"
        : document.querySelector(".wts-left[data-ready]")
          ? "attached"
          : "detached"
    return {
      sessions: `${tabs.loaded} / ${tabs.limit}`,
      drafts: tabs.drafts,
      unknown: tabs.unknown,
      running: busyRoots().size,
      listed: sessions()?.length ?? 0,
      active: `${Object.values(stats.running).reduce((a, b) => a + b, 0)} / ${info.limit}`,
      queued: stats.queued,
      wait: `${Math.round(stats.longestWaitMs)} ms`,
      slow: info.slow,
      projects: `${projects()?.length ?? 0} / ${gitDirectories().length}`,
      fetch: time(lastFetch()),
      github: info.github,
      success: time(info.githubAt),
      sidebar: ctx.t(`diagnostics.${sidebar}`),
      desktop: ctx.app.version.match(/^\d+\.\d+\.\d+/)?.[0] ?? "—",
      sdk: dependencies["@opencode/plugin"],
    }
  }
  const showDiagnostics = () =>
    ctx.dialogs.open(() => {
      const [data, setData] = createSignal(untrack(snapshot))
      const [rate, setRate] = createSignal("—")
      const [loading, setLoading] = createSignal(false)
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      const refresh = async () => {
        setData(untrack(snapshot))
        const rpc = untrack(gitRpc)
        if (!rpc || untrack(loading)) return
        setLoading(true)
        try {
          const result = await rpc.githubRateLimit({}, { signal: controller.signal })
          setRate(result.rate ? `${result.rate.remaining} / ${result.rate.limit}` : "—")
        } catch {
          setRate("—")
        } finally {
          setLoading(false)
        }
      }
      void refresh()
      const rows = () =>
        Object.entries({ ...data(), rate: rate() }).map(([key, value]) => [ctx.t(`diagnostics.${key}`), String(value)])
      const copy = async () => {
        try {
          await ctx.system.copy(
            rows()
              .map((row) => row.join(": "))
              .join("\n"),
          )
          ctx.toast.show({ variant: "success", title: ctx.t("diagnostics.copied") })
        } catch {
          ctx.toast.show({ variant: "error", title: ctx.t("folder.copyFailed") })
        }
      }
      return (
        <ui.Dialog
          title={ctx.t("diagnostics.title")}
          description={ctx.t("diagnostics.description")}
          footer={
            <>
              <ui.Button variant="ghost" disabled={loading()} onClick={() => void refresh()}>
                {ctx.t("prs.refresh")}
              </ui.Button>
              <ui.Button variant="submit" onClick={() => void copy()}>
                {ctx.t("diagnostics.copy")}
              </ui.Button>
            </>
          }
        >
          <dl class="wts-diagnostics">
            <For each={rows()}>
              {(row) => (
                <>
                  <dt>{row[0]}</dt>
                  <dd>{row[1]}</dd>
                </>
              )}
            </For>
          </dl>
        </ui.Dialog>
      )
    })
  return showDiagnostics
}
