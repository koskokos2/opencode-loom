import { Command } from "@opencode/plugin/gui"
import { createSignal, For, Show } from "solid-js"
import { serverError } from "../format"
import { basename } from "../paths"
import { SERVER, type LoomClient } from "../plugin-context"
import type { MergeAndDiscardDeps } from "./merge-discard"
import { ActivityTimeline } from "./activity-timeline"
import { failures } from "./failures"

type Preview = Awaited<ReturnType<LoomClient["gitInspectBackup"]>>

export function createGitActivity({ ctx, gitRpc, fixFailure, runningInside }: MergeAndDiscardDeps) {
  const ui = ctx.ui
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
        .catch((cause: unknown) => setFailure(serverError(cause).message))
      const reason = () => preview()?.blocked || (runningInside(directory) ? ctx.t("activity.running") : "")
      const restore = async (separate: boolean) => {
        if (saving() || !preview() || (!separate && reason())) return
        setSaving(true)
        const recovery = {
          title: ctx.t("activity.restoreTitle"),
          detail: ctx.t("git.details"),
          reveal: () => inspect(directory, sha),
        }
        try {
          const response = await rpc.gitRestoreBackup({ directory, sha, separate })
          if (!response.ok) {
            failures(ctx).report(directory, "restore", recovery)
            setFailure(response.output)
            return
          }
          failures(ctx).report(directory, "restore")
          handle.close()
          update?.()
          ctx.toast.show({ variant: "success", title: ctx.t("activity.restored"), description: response.output })
        } catch (cause) {
          failures(ctx).report(directory, "restore", recovery)
          setFailure(serverError(cause).message)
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
                <ui.Button variant="submit" busy={saving()} onClick={() => void restore(!!reason())}>
                  {ctx.t(reason() ? "activity.separate" : "activity.restore")}
                </ui.Button>
              </Show>
            </>
          }
        >
          <div class="wts-backup">
            <Show when={failure()}>
              <p role="alert" class="wts-git-failed">
                {failure()}
              </p>
            </Show>
            <Show
              when={preview()}
              fallback={
                <Show when={!failure()}>
                  <span role="status">
                    <span class="wts-spinner" aria-hidden="true" /> {ctx.t("activity.loading")}
                  </span>
                </Show>
              }
            >
              {(value) => (
                <>
                  <p>
                    {reason()} {ctx.t(reason() ? "activity.detached" : "activity.keep")}
                  </p>
                  <For each={value().sections}>
                    {(section) => (
                      <section>
                        <h3>
                          {ctx.t(section.kind === "untracked" ? "activity.untracked" : `changes.mode.${section.kind}`)}{" "}
                          <span>{section.files.length}</span>
                        </h3>
                        <pre class="wts-backup-files">{section.files.join("\n")}</pre>
                        <details>
                          <summary>{ctx.t("activity.diff")}</summary>
                          <pre class="wts-git-log">{section.patch}</pre>
                        </details>
                      </section>
                    )}
                  </For>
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
    ctx.dialogs.open((handle) => (
      <ui.Dialog title={ctx.t("activity.title")} description={basename(directory)}>
        <ActivityTimeline
          ctx={ctx}
          directory={directory}
          rpc={rpc}
          inspect={(sha, refresh) => inspect(directory, sha, refresh)}
          fix={(report) => {
            handle.close()
            void fixFailure(report)
          }}
        />
      </ui.Dialog>
    ))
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
