import type { ServerRef, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { Loom } from "../../rpc"
import type { GitCheck, GitInfo, GitWatcher } from "../../rpc/git-types"
import { GIT_FOLDER_PRIORITY, type GitFolderActivity } from "../git-activity"
import { basename } from "../paths"
import type { GuiContext } from "../plugin-context"

const GIT_WATCHER_SETUP = "git config --local core.fsmonitor true"
const GIT_UNTRACKED_CACHE_SETUP = "git config --local core.untrackedCache true"

export type GitWatcherSetupDeps = {
  ctx: GuiContext
  gitActivity: () => Map<string, "idle" | "recent" | "running" | "current">
  gitCheckAge: (time: number) => string
  gitCheckFailed: (directory: string) => boolean
  gitChecks: Record<string, GitCheck | undefined>
  gitDirectories: Accessor<string[]>
  gitRefreshInterval: (directory: string, activity: GitFolderActivity) => 60000 | 10000 | 20000
  now: Accessor<number>
  readGitBatches: (
    ref: NonNullable<ReturnType<() => ServerRef | undefined>>,
    directories: string[],
    options?: { fresh?: boolean; urgent?: boolean; refreshWatcher?: boolean; onChecked?: (directory: string) => void },
  ) => Promise<boolean>
  server: () => ServerRef | undefined
  ui: Ui
  WatcherState: (props: { watcher: GitWatcher }) => JSX.Element
}

export function createGitWatcherSetup(deps: GitWatcherSetupDeps) {
  const {
    ctx,
    gitActivity,
    gitCheckAge,
    gitCheckFailed,
    gitChecks,
    gitDirectories,
    gitRefreshInterval,
    now,
    readGitBatches,
    server,
    ui,
    WatcherState,
  } = deps
  const showGitWatcherSetup = () =>
    ctx.dialogs.open(() => {
      const [info, setInfo] = createSignal<GitInfo>()
      const [refreshInfo, setRefreshInfo] = createSignal(0)
      const [refreshing, setRefreshing] = createSignal(false)
      const [query, setQuery] = createSignal("")
      const activity = createMemo(() => {
        now()
        return gitActivity()
      })
      const activityOf = (directory: string) => activity().get(directory) ?? "idle"
      const folderSummary = () => {
        const active = activity().size
        return ctx.t("settings.gitWatcherSummary", { active, idle: gitDirectories().length - active })
      }
      const folders = createMemo(() => {
        const needle = query().trim().toLowerCase()
        const priority = (directory: string) => GIT_FOLDER_PRIORITY[activityOf(directory)]
        return gitDirectories()
          .filter((directory) => directory.toLowerCase().includes(needle))
          .sort((a, b) => priority(b) - priority(a))
      })
      createEffect(
        on([() => server()?.client, refreshInfo], ([client]) => {
          if (!client) {
            setInfo({})
            return
          }
          const request = new AbortController()
          onCleanup(() => request.abort())
          void client
            .rpc(Loom)
            .gitInfo({}, { signal: request.signal })
            .then(
              (result) => !request.signal.aborted && setInfo(result as GitInfo),
              () => !request.signal.aborted && setInfo({}),
            )
        }),
      )
      const unavailable = () => ctx.t("settings.gitWatcherUnavailable")
      const missingInfo = () => (info() ? unavailable() : ctx.t("settings.gitWatcherChecking"))
      const refresh = async () => {
        const ref = server()
        if (!ref || refreshing()) return
        setRefreshInfo((value) => value + 1)
        const directories = gitDirectories()
        if (directories.length === 0) return
        setRefreshing(true)
        try {
          const succeeded = await readGitBatches(ref, directories, {
            fresh: true,
            urgent: true,
            refreshWatcher: true,
          })
          if (!succeeded) ctx.toast.show({ variant: "error", title: ctx.t("settings.gitWatcherRefreshFailed") })
        } finally {
          setRefreshing(false)
        }
      }
      const copy = async (command: string) => {
        try {
          await ctx.system.copy(command)
          ctx.toast.show({ title: ctx.t("changes.copied") })
        } catch {
          ctx.toast.show({ variant: "error", title: ctx.t("settings.gitWatcherCopyFailed") })
        }
      }
      const duration = (check: GitCheck) => ctx.t("settings.gitWatcherDuration", { duration: check.durationMs })
      const support = () => info()?.watcherSupported
      return (
        <ui.Dialog
          size="large"
          title={ctx.t("settings.gitWatcher")}
          description={ctx.t("settings.gitWatcherDescription")}
        >
          <div class="wts-git-watcher">
            <div class="wts-git-diagnostics">
              <div class="wts-git-runtime">
                <span class="wts-git-runtime-icon" aria-hidden="true">
                  <ui.Icon name="branch" size="small" />
                </span>
                <dl>
                  <div>
                    <dt>{ctx.t("settings.gitWatcherGit")}</dt>
                    <dd>
                      <strong>
                        <Show when={info()?.version} fallback={missingInfo()}>
                          {(version) => ctx.t("settings.gitWatcherVersion", { version: version() })}
                        </Show>
                      </strong>
                      <Show when={info()?.executable}>
                        {(executable) => <code class="wts-git-detail">{executable()}</code>}
                      </Show>
                    </dd>
                  </div>
                  <div>
                    <dt>{ctx.t("settings.gitWatcherSupport")}</dt>
                    <dd>
                      <span class="wts-git-badge" data-tone={support() ? "good" : "muted"}>
                        {support() === undefined
                          ? missingInfo()
                          : ctx.t(support() ? "settings.gitWatcherSupported" : "settings.gitWatcherUnsupported")}
                      </span>
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
            <section class="wts-git-folders">
              <div class="wts-git-toolbar">
                <div>
                  <h3>{ctx.t("settings.gitWatcherFolders")}</h3>
                  <span class="wts-git-detail">{folderSummary()}</span>
                </div>
                <div class="wts-git-actions">
                  <Show when={gitDirectories().length > 1}>
                    <ui.TextInput
                      type="search"
                      label={ctx.t("settings.gitWatcherFilter")}
                      placeholder={ctx.t("settings.gitWatcherFilter")}
                      value={query()}
                      onInput={setQuery}
                    />
                  </Show>
                  <ui.Button
                    size="small"
                    variant="neutral"
                    disabled={refreshing() || !server()}
                    onClick={() => void refresh()}
                  >
                    <span aria-live="polite">
                      {ctx.t(refreshing() ? "settings.gitWatcherRefreshing" : "settings.gitWatcherRefresh")}
                    </span>
                  </ui.Button>
                </div>
              </div>
              <Show
                when={folders().length > 0}
                fallback={
                  <p class="wts-git-empty" role="status">
                    {ctx.t(gitDirectories().length ? "settings.gitWatcherNoMatch" : "settings.gitWatcherEmpty")}
                  </p>
                }
              >
                <div class="wts-git-checks">
                  <table aria-label={ctx.t("settings.gitWatcher")}>
                    <thead>
                      <tr>
                        <th scope="col">{ctx.t("settings.gitWatcherFolder")}</th>
                        <th scope="col">{ctx.t("settings.gitWatcherInterval")}</th>
                        <th scope="col">{ctx.t("settings.gitWatcherLastCheck")}</th>
                        <th scope="col">{ctx.t("settings.gitWatcherColumn")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={folders()}>
                        {(directory) => (
                          <tr data-current={activityOf(directory) === "current"}>
                            <th scope="row" title={directory}>
                              {basename(directory)}
                            </th>
                            <td>
                              <strong>
                                {ctx.t("settings.gitWatcherSeconds", {
                                  seconds: gitRefreshInterval(directory, activityOf(directory)) / 1000,
                                })}
                              </strong>
                              <span class="wts-git-detail">
                                {gitCheckFailed(directory) && activityOf(directory) !== "idle"
                                  ? ctx.t("settings.gitWatcherRetry", {
                                      activity: ctx.t(`settings.gitWatcher.activity.${activityOf(directory)}`),
                                    })
                                  : ctx.t(`settings.gitWatcher.activity.${activityOf(directory)}`)}
                              </span>
                            </td>
                            <td>
                              <Show
                                when={gitChecks[directory]}
                                fallback={<span class="wts-git-detail">{ctx.t("settings.gitWatcherNotChecked")}</span>}
                              >
                                {(check) => (
                                  <>
                                    <Show
                                      when={gitCheckFailed(directory)}
                                      fallback={<strong>{duration(check())}</strong>}
                                    >
                                      <span class="wts-git-badge" data-tone="attention">
                                        {ctx.t("settings.gitWatcherCheckFailed")}
                                      </span>
                                    </Show>
                                    <span class="wts-git-detail">
                                      {gitCheckFailed(directory) ? `${duration(check())} · ` : ""}
                                      {gitCheckAge(check().checkedAt)}
                                    </span>
                                  </>
                                )}
                              </Show>
                            </td>
                            <td>
                              <Show
                                when={gitChecks[directory]?.watcher}
                                fallback={
                                  <Show when={gitChecks[directory]} fallback={<span class="wts-git-detail">—</span>}>
                                    <span class="wts-git-badge">{unavailable()}</span>
                                  </Show>
                                }
                              >
                                {(watcher) => <WatcherState watcher={watcher()} />}
                              </Show>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </div>
              </Show>
              <details class="wts-git-policy">
                <summary>{ctx.t("settings.gitWatcherPolicy")}</summary>
                <p>{ctx.t("settings.gitWatcherPolling")}</p>
              </details>
            </section>
            <details class="wts-git-setup">
              <summary>{ctx.t("settings.gitWatcherOptional")}</summary>
              <section>
                <h4>{ctx.t("settings.gitWatcherSetupTitle")}</h4>
                <p>{ctx.t("settings.gitWatcherCommands")}</p>
                <div class="wts-git-command">
                  <pre class="wts-git-log">{GIT_WATCHER_SETUP}</pre>
                  <ui.Button size="small" variant="ghost" onClick={() => void copy(GIT_WATCHER_SETUP)}>
                    {ctx.t("settings.gitWatcherCopy")}
                  </ui.Button>
                </div>
                <p>{ctx.t("settings.gitWatcherStart", { command: "git status" })}</p>
              </section>
              <section>
                <h4>{ctx.t("settings.gitWatcherCacheTitle")}</h4>
                <p>{ctx.t("settings.gitWatcherCache")}</p>
                <div class="wts-git-command">
                  <pre class="wts-git-log">{GIT_UNTRACKED_CACHE_SETUP}</pre>
                  <ui.Button size="small" variant="ghost" onClick={() => void copy(GIT_UNTRACKED_CACHE_SETUP)}>
                    {ctx.t("settings.gitWatcherCopyCache")}
                  </ui.Button>
                </div>
              </section>
            </details>
          </div>
        </ui.Dialog>
      )
    })
  return showGitWatcherSetup
}
