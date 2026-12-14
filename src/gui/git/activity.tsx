import { Command } from "@opencode/plugin/gui"
import { createSignal, For, Show } from "solid-js"
import { basename } from "../paths"
import { SERVER, type LoomClient } from "../plugin-context"
import type { MergeAndDiscardDeps } from "./merge-discard"

type Entry = Awaited<ReturnType<LoomClient["gitActivity"]>>["entries"][number]
type Preview = Awaited<ReturnType<LoomClient["gitInspectBackup"]>>

export function createGitActivity({ ctx, gitRpc, fixFailure, runningInside }: MergeAndDiscardDeps) {
  const ui = ctx.ui
  const error = (cause: unknown) =>
    ctx.toast.show({
      variant: "error",
      title: ctx.t("activity.failed"),
      description: cause instanceof Error ? cause.message : String(cause),
    })
  const inspect = (directory: string, sha: string, update?: () => void) => {
    const rpc = gitRpc()
    if (!rpc) return
    ctx.dialogs.open((handle) => {
      const [preview, setPreview] = createSignal<Preview>()
      const [saving, setSaving] = createSignal(false)
      const [failure, setFailure] = createSignal("")
      void rpc
        .gitInspectBackup({ directory, sha })
        .then(setPreview)
        .catch((cause: unknown) => setFailure(String(cause)))
      const reason = () => preview()?.blocked || (runningInside(directory) ? ctx.t("activity.running") : "")
      const restore = async (separate: boolean) => {
        if (saving() || !preview() || (!separate && reason())) return
        setSaving(true)
        try {
          const response = await rpc.gitRestoreBackup({ directory, sha, separate })
          if (!response.ok) {
            setFailure(response.output)
            return
          }
          handle.close()
          update?.()
          ctx.toast.show({ variant: "success", title: ctx.t("activity.restored"), description: response.output })
        } catch (cause) {
          setFailure(String(cause))
        } finally {
          setSaving(false)
        }
      }
      return (
        <ui.Dialog
          title={ctx.t("activity.restoreTitle")}
          description={`${basename(directory)} · ${sha.slice(0, 7)}`}
          footer={
            <>
              <ui.Button variant="ghost" disabled={saving()} onClick={handle.close}>
                {ctx.t("pr.cancel")}
              </ui.Button>
              <Show when={preview() && !failure()}>
                <ui.Button variant="submit" disabled={saving()} onClick={() => void restore(!!reason())}>
                  {ctx.t(saving() ? "activity.restoring" : reason() ? "activity.separate" : "activity.restore")}
                </ui.Button>
              </Show>
            </>
          }
        >
          <div class="wts-activity">
            <Show when={failure()}>
              <p role="alert" class="wts-git-failed">
                {failure()}
              </p>
            </Show>
            <Show when={preview()} fallback={!failure() && ctx.t("activity.loading")}>
              {(value) => (
                <>
                  <p>
                    {reason()} {ctx.t(reason() ? "activity.detached" : "activity.keep")}
                  </p>
                  <pre class="wts-git-log">{value().files.join("\n")}</pre>
                  <details>
                    <summary>{ctx.t("activity.diff")}</summary>
                    <pre class="wts-git-log">{value().patch}</pre>
                  </details>
                </>
              )}
            </Show>
          </div>
        </ui.Dialog>
      )
    })
  }
  const gitActivity = (directory: string) => {
    const rpc = gitRpc()
    if (!rpc) return
    ctx.dialogs.open((handle) => {
      const [entries, setEntries] = createSignal<Entry[]>()
      const [query, setQuery] = createSignal("")
      const [filter, setFilter] = createSignal("all")
      const [failure, setFailure] = createSignal("")
      const refresh = () => {
        setFailure("")
        void rpc
          .gitActivity({ directory })
          .then((data) => setEntries(data.entries))
          .catch((cause: unknown) => setFailure(String(cause)))
      }
      refresh()
      const title = (item: Entry) => ctx.t(`git.title.${item.action}`)
      const details = (item: Entry) =>
        [
          `${title(item)} · ${new Date(item.at).toLocaleString()} · ${item.duration} ms`,
          `${item.from} ${item.before.slice(0, 7)} → ${item.to} ${item.after.slice(0, 7)}`,
          item.reason,
          item.backup,
          item.restored,
          item.destination,
        ]
          .filter(Boolean)
          .join("\n")
      const matches = () =>
        entries()?.filter(
          (item) =>
            (filter() === "all" || (filter() === "backups" ? item.backup : !item.ok)) &&
            details(item).toLowerCase().includes(query().trim().toLowerCase()),
        )
      const state = (item: Entry) =>
        !item.available
          ? "activity.removed"
          : entries()?.some((entry) => entry.restored === item.backup)
            ? "activity.applied"
            : item.action !== "discard" && item.ok
              ? "activity.reapplied"
              : "activity.backup"
      const fix = (item: Entry) => {
        handle.close()
        void fixFailure({
          action: title(item),
          at: item.at,
          source: ctx.t("activity.title"),
          directory,
          state: { branch: item.from, head: item.before },
          output: details(item),
        })
      }
      return (
        <ui.Dialog title={ctx.t("activity.title")} description={basename(directory)}>
          <div class="wts-activity">
            <div class="wts-activity-tools">
              <For each={["all", "backups", "failedOnly"]}>
                {(key) => (
                  <button type="button" aria-pressed={filter() === key} onClick={() => setFilter(key)}>
                    {ctx.t(`activity.${key}`)}
                  </button>
                )}
              </For>
              <input
                type="search"
                aria-label={ctx.t("activity.search")}
                placeholder={ctx.t("activity.search")}
                onInput={(event) => setQuery(event.currentTarget.value)}
              />
            </div>
            <Show when={failure()}>
              <p role="alert">
                {failure()} <button onClick={refresh}>{ctx.t("retry")}</button>
              </p>
            </Show>
            <For each={matches()} fallback={!failure() && ctx.t(entries() ? "activity.empty" : "activity.loading")}>
              {(item) => (
                <details class="wts-activity-entry">
                  <summary>
                    <span classList={{ "wts-git-failed": !item.ok }}>
                      {item.ok ? "✓" : "×"} {title(item)}
                    </span>
                    <time>{new Date(item.at).toLocaleString()}</time>
                    <small>
                      {[item.to, item.reason, item.backup && ctx.t(state(item))].filter(Boolean).join(" · ")}
                    </small>
                  </summary>
                  <pre class="wts-git-log">{details(item)}</pre>
                  <div class="wts-activity-tools">
                    <Show when={item.available && item.backup}>
                      {(sha) => (
                        <ui.Button variant="ghost" onClick={() => inspect(directory, sha(), refresh)}>
                          {ctx.t("activity.inspect")}
                        </ui.Button>
                      )}
                    </Show>
                    <Show when={!item.ok}>
                      <ui.Button variant="ghost" onClick={() => fix(item)}>
                        {ctx.t("git.fixInSession")}
                      </ui.Button>
                    </Show>
                    <ui.Button
                      variant="ghost"
                      onClick={() =>
                        void navigator.clipboard
                          .writeText(details(item))
                          .then(() => ctx.toast.show({ variant: "success", title: ctx.t("prs.copied") }))
                          .catch(error)
                      }
                    >
                      {ctx.t("activity.copy")}
                    </ui.Button>
                  </div>
                </details>
              )}
            </For>
          </div>
        </ui.Dialog>
      )
    })
  }
  ctx.add(Command, (): Command => {
    const session = ctx.sessions.current()
    const directory = session?.server.id === SERVER ? session.location?.directory : undefined
    return {
      id: "git-activity",
      title: ctx.t("activity.title"),
      group: ctx.t("title"),
      section: "navigation",
      enabled: !!directory,
      run: () => {
        if (directory) gitActivity(directory)
      },
    }
  })
  return { gitActivity, inspect }
}
