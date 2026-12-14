import type { Accessor } from "solid-js"
import { createEffect, createSignal, Show, untrack } from "solid-js"
import { type PrRef, prRefKey } from "../../changes-panel/pr-ref"
import { asBranchPr } from "../../pr-queue"
import type {
  BranchPullRequest,
  PullRequest,
  PullRequestDetails,
  PullRequests,
  ReviewPrItem,
} from "../../rpc/github-types"
import type { SprintPullRequests } from "../../rpc/linear-types"
import type { createChangesWiring } from "../changes/changes-wiring"
import type { createPopup } from "../dialog/popup"
import type { createGitState } from "../git/git-state"
import type { createPanels } from "../panels"
import type { GuiContext, LoomClient } from "../plugin-context"
import { SERVER } from "../plugin-context"
import type { createReviewFlow } from "../review/review-flow"
import type { createMoves } from "../sessions/moves"
import type { createSessionList } from "../sessions/session-list"
import type { createBranchPrs } from "./branch-prs"
import type { createPrDetails } from "./pr-details"

// A pull request link pasted into the PRs search: the folders whose origin is that repo can review it.
export const PR_LINK = /github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i

export type PrLinksDeps = {
  branchPr: ReturnType<typeof createBranchPrs>["branchPr"]
  ctx: GuiContext
  currentDialog: ReturnType<typeof createPopup>["currentDialog"]
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  gitRpc: () => LoomClient | undefined
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  openReview: ReturnType<typeof createReviewFlow>["openReview"]
  prChangesKey: ReturnType<typeof createChangesWiring>["prChangesKey"]
  prDetailsErrors: ReturnType<typeof createPrDetails>["prDetailsErrors"]
  projects: ReturnType<typeof createSessionList>["projects"]
  prPanel: ReturnType<typeof createPanels>["prPanel"]
  prQuery: Accessor<string>
  prs: Accessor<PullRequests | undefined>
  prTargetOf: ReturnType<typeof createPanels>["prTargetOf"]
  refreshPrDetails: ReturnType<typeof createPrDetails>["refreshPrDetails"]
  reviewPr: ReturnType<typeof createReviewFlow>["reviewPr"]
  setPrTarget: ReturnType<typeof createPanels>["setPrTarget"]
  showPrTab: ReturnType<typeof createPanels>["showPrTab"]
  sprint: Accessor<SprintPullRequests | undefined>
  whenRouted: ReturnType<typeof createMoves>["whenRouted"]
}

export function createPrLinks(deps: PrLinksDeps) {
  const {
    branchPr,
    ctx,
    currentDialog,
    gitDirectories,
    gitRpc,
    gitStates,
    newSession,
    openReview,
    prChangesKey,
    prDetailsErrors,
    projects,
    prPanel,
    prQuery,
    prs,
    prTargetOf,
    refreshPrDetails,
    reviewPr,
    setPrTarget,
    showPrTab,
    sprint,
    whenRouted,
  } = deps
  // Your listed PR as the sidebar knows it: the sidebar's own entry where a folder has its branch checked out, so the
  // two always agree, else one built from the list, which has no approvals count or other people's comment times.
  const listedBranchPr = (pr: PullRequest): { pr: BranchPullRequest; directory?: string } => {
    const directory = prCheckedOut(pr)
    const known = directory ? branchPr(directory) : undefined
    if (known && known.repo.toLowerCase() === pr.repo.toLowerCase() && known.number === pr.number)
      return { pr: known, directory }
    return { directory, pr: asBranchPr(pr) }
  }

  // The folder checked out on the PR's branch; Review PR names a fork's branch after its owner.
  const foldersOf = (repo: string) => prs()?.folders[repo] ?? sprint()?.folders[repo] ?? []
  const prCheckedOut = (pr: PullRequest) =>
    foldersOf(pr.repo).find((item) => {
      const current = gitStates()[item]?.branch
      return current === pr.branch || (pr.fork && pr.author && current === `${pr.author}/${pr.branch}`)
    })
  const prFolder = (pr: PullRequest) => {
    const folders = foldersOf(pr.repo)
    const root = projects().find((project) => folders.includes(project.canonical))?.canonical
    return prCheckedOut(pr) ?? root ?? folders[0]
  }
  // When the current session's folder is already checked out on the PR's branch, the PR opens in that session
  // instead of a new one; if the panel already shows that PR, nothing changes. Returns false for any other session.
  const openPrInCurrent = (pr: PullRequest) => {
    const current = ctx.sessions.current()
    const checkedOut = prCheckedOut(pr)
    if (!current || !checkedOut || current.directory !== checkedOut) return false
    currentDialog()?.close()
    const target = prTargetOf(current.id)
    const shown = target?.repo === pr.repo && target.number === pr.number
    if (shown && ctx.layout.state(prPanel.panelKey, current) === "visible") return true
    if (!shown) setPrTarget(current.id, { repo: pr.repo, number: pr.number })
    ctx.layout.open(prPanel.panelKey, current)
    return true
  }
  const reviewItemOf = (pr: PullRequest): ReviewPrItem => ({
    repo: pr.repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    branch: pr.branch,
    base: pr.base ?? "",
    author: pr.author ?? "",
    draft: pr.draft,
    state: "open",
    fork: !!pr.fork,
    updated: pr.updated,
  })
  // Someone else's PR opens like a review: where it's already checked out, as it is, else through Review PR, which
  // checks it out. Either way the session gets the PR panel and Changes with the PR's commits.
  const openRequestedPr = (pr: PullRequest) => {
    if (openPrInCurrent(pr)) return
    const folder = prFolder(pr)
    if (!folder) return openPr(pr)
    const item = reviewItemOf(pr)
    const checkedOut = prCheckedOut(pr)
    if (!checkedOut) return reviewPr(folder, item)
    currentDialog()?.close()
    void openReview(checkedOut, item, { ok: true, output: "", branch: gitStates()[checkedOut]?.branch })
  }
  // Folders by repo: from the PR list once it has loaded, else from the folders' origins, read when a link is pasted
  // so the link doesn't wait for the list.
  const [folderRepos, setFolderRepos] = createSignal<Record<string, string>>()
  let folderReposKey = ""
  const loadFolderRepos = () => {
    const rpc = gitRpc()
    const directories = gitDirectories()
    const key = directories.join("\n")
    if (!rpc || key === folderReposKey) return
    folderReposKey = key
    void (rpc.githubFolderRepos({ directories }) as Promise<{ repos: Record<string, string> }>)
      .then((result) => setFolderRepos(result.repos))
      .catch(() => undefined)
  }
  const repoFolders = (): Record<string, string[]> | undefined => {
    const listed = prs()
    if (listed?.status === "ok") return listed.folders
    const repos = folderRepos()
    if (!repos) return undefined
    const folders: Record<string, string[]> = {}
    for (const [directory, repo] of Object.entries(repos)) (folders[repo] ??= []).push(directory)
    return folders
  }
  // `known` is undefined while it isn't known yet which folders have the link's repo.
  const prLink = (text: string) => {
    const match = PR_LINK.exec(text.trim())
    if (!match) return undefined
    const typed = `${match[1]}/${match[2]}`.toLowerCase()
    const folders = repoFolders()
    const repo = folders ? Object.keys(folders).find((key) => key.toLowerCase() === typed) : undefined
    return {
      repo: repo ?? `${match[1]}/${match[2]}`,
      known: folders ? !!repo : undefined,
      number: Number(match[3]),
      url: match[0],
    }
  }
  // A link shows in place of the PR list, even while that list loads; when gh can't be used, its status shows instead.
  const pastedLink = () => (!prs() || prs()?.status === "ok" ? prLink(prQuery()) : undefined)
  const [linkBusy, setLinkBusy] = createSignal(false)
  const linkRoot = (repo: string) => {
    const folders = repoFolders()?.[repo] ?? []
    return projects().find((project) => folders.includes(project.canonical))?.canonical ?? folders[0]
  }
  const lookupLink = async (link: { repo: string; number: number; url: string }) => {
    const rpc = gitRpc()
    const root = linkRoot(link.repo)
    if (!rpc || !root) return undefined
    return rpc.githubSearchReviewPrs({ directory: root, query: `https://${link.url}` })
  }
  // A pasted link is looked up right away, so a merged or closed PR is marked before it's picked.
  const [linkInfo, setLinkInfo] = createSignal<{ url: string; loading: boolean; item?: ReviewPrItem }>()
  createEffect(() => {
    const link = pastedLink()
    if (!link) return
    if (link.known === undefined) return loadFolderRepos()
    if (!link.known) return
    const url = link.url
    if (linkInfo()?.url === url) return
    setLinkInfo({ url, loading: true })
    lookupLink(link)
      .then((result) => {
        if (linkInfo()?.url !== url) return
        setLinkInfo({ url, loading: false, item: result?.items.find((entry) => entry.number === link.number) })
      })
      .catch(() => {
        if (linkInfo()?.url === url) setLinkInfo({ url, loading: false })
      })
  })
  const linkLoading = (link: { url: string; known?: boolean }) => {
    const info = linkInfo()
    return link.known === undefined || (info?.url === link.url && info.loading)
  }
  // A link to a repo no folder has is read from GitHub straight away, so access and the PR's state show before Enter.
  // A read that failed is tried again, and one over a minute old is redone, whenever the link shows again.
  const [remoteLink, setRemoteLink] = createSignal<{
    url: string
    loading: boolean
    at: number
    pr?: NonNullable<PullRequestDetails["pr"]>
  }>()
  const REMOTE_LINK_FRESH_MS = 60_000
  createEffect(() => {
    const link = pastedLink()
    if (!link || link.known !== false || !gitRpc()) return
    const url = link.url
    const known = untrack(remoteLink)
    if (known?.url === url && (known.loading || (known.pr && Date.now() - known.at < REMOTE_LINK_FRESH_MS))) return
    setRemoteLink({ url, loading: true, at: Date.now() })
    void refreshPrDetails(link).then((pr) => {
      if (remoteLink()?.url === url) setRemoteLink({ url, loading: false, at: Date.now(), ...(pr ? { pr } : {}) })
    })
  })
  const remoteLinkOf = (url: string) => {
    const info = remoteLink()
    return info?.url === url ? info : undefined
  }
  const remoteLinkError = (link: PrRef) => prDetailsErrors()[prRefKey(link).toLowerCase()]
  // Without a folder for the repo nothing can be checked out, so the PR and GitHub's diff open in the open session,
  // beside the PR the session already shows rather than in its place.
  const openRemoteLink = (link: { repo: string; number: number; url: string }) => {
    const pr = remoteLinkOf(link.url)?.pr
    const session = ctx.sessions.current()
    if (!pr || !session) return
    currentDialog()?.close()
    showPrTab(session, pr, "link")
    ctx.layout.open(prChangesKey(session, pr), session, { tab: "append" })
  }
  const linkItem = (url: string) => {
    const info = linkInfo()
    return info?.url === url ? info.item : undefined
  }
  // Uses the PR's details (branch and base), then opens it where it's checked out or runs Review PR.
  const reviewLink = async (link: { repo: string; number: number; url: string }) => {
    if (!gitRpc() || !linkRoot(link.repo) || linkBusy()) return
    const known = linkItem(link.url)
    if (known && known.state !== "open") return
    setLinkBusy(true)
    try {
      const result = known ? { items: [known] } : await lookupLink(link)
      const item = result?.items.find((entry) => entry.number === link.number)
      if (!item) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("prs.linkNotFound", { number: link.number }),
          ...(result && "message" in result && result.message ? { description: result.message } : {}),
        })
        return
      }
      if (item.state !== "open") return
      await openRequestedPr({
        repo: item.repo,
        number: item.number,
        title: item.title,
        url: item.url,
        draft: item.draft,
        branch: item.branch,
        base: item.base,
        author: item.author,
        fork: item.fork,
        updated: item.updated,
        review: "",
        checks: "",
        comments: 0,
        unresolved: 0,
      })
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: ctx.t("prs.linkNotFound", { number: link.number }),
        description: String(cause),
      })
    } finally {
      setLinkBusy(false)
    }
  }
  // Your own PR opens where its branch is checked out. When no folder has it, Review PR checks it out, asking which
  // worktree to use when there's a choice. Without a local folder, it opens in the current session.
  const openPr = async (pr: PullRequest) => {
    if (openPrInCurrent(pr)) return
    const folder = prFolder(pr)
    if (folder && !prCheckedOut(pr)) return reviewPr(folder, reviewItemOf(pr))
    return openPrPanel(folder, pr)
  }
  // Opens the PR panel in a new (or unused) session in `directory`, as the folder is; without one, in the open session.
  const openPrPanel = async (directory: string | undefined, pr: { repo: string; number: number }) => {
    currentDialog()?.close()
    const sessionID = directory ? await newSession(directory) : ctx.sessions.current()?.id
    if (!sessionID) return
    setPrTarget(sessionID, { repo: pr.repo, number: pr.number })
    if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
    whenRouted(sessionID, () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(prPanel.panelKey, session)
    })
  }

  const RemoteLinkRow = (props: { link: { repo: string; number: number; url: string } }) => {
    const info = () => remoteLinkOf(props.link.url)
    const pr = () => info()?.pr
    const error = () => (info()?.loading || pr() ? undefined : remoteLinkError(props.link))
    const session = () => ctx.sessions.current()
    const state = () => {
      const value = pr()?.state.toLowerCase()
      return value === "merged" || value === "closed" ? value : undefined
    }
    return (
      <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.prs")}>
        <button
          type="button"
          role="option"
          class="wts-row wts-pr-row"
          disabled={!pr() || !session()}
          onClick={() => openRemoteLink(props.link)}
        >
          <span class="wts-stack">
            <span class="wts-label">
              {ctx.t("prs.linkOpenHere", { number: props.link.number })}
              <Show when={pr()}>{(item) => <span class="wts-pr-link-title">{item().title}</span>}</Show>
              <Show when={info()?.loading ?? true}>
                <span class="wts-spinner wts-pr-link-spinner" aria-label={ctx.t("prs.linkChecking")} />
              </Show>
            </span>
            <span class="wts-subtext wts-pr-line">
              <span>{props.link.repo}</span>
              <Show when={state()}>
                {(value) => (
                  <span class="wts-pr-state" data-state={value()}>
                    {ctx.t(value() === "merged" ? "review.merged" : "review.closed")}
                  </span>
                )}
              </Show>
              <span>
                {error() !== undefined
                  ? error()
                    ? ctx.t("prs.linkUnreadable", { number: props.link.number, message: error() ?? "" })
                    : ctx.t("prs.linkNotFound", { number: props.link.number })
                  : session()
                    ? ctx.t("prs.linkOpenHereHint", { repo: props.link.repo })
                    : ctx.t("prs.linkNoSession", { repo: props.link.repo })}
              </span>
            </span>
          </span>
        </button>
      </div>
    )
  }
  return {
    linkBusy,
    linkItem,
    linkLoading,
    listedBranchPr,
    openListed: (pr: PullRequest) => openPrInCurrent(pr) || openPrPanel(prFolder(pr), pr),
    openPr,
    openRequestedPr,
    pastedLink,
    prLink,
    RemoteLinkRow,
    reviewLink,
  }
}
