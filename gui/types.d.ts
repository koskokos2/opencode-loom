type GitState = import("../src/rpc/git-types").GitState
type BranchPr = import("../src/rpc/github-types").BranchPullRequest
type Collision = import("../src/agent-activity").Collision
type ModelAlias = { id: string; name: string; providerID: string; modelID: string; variant: string }
type Sprint = import("../src/rpc/linear-types").SprintPullRequests
type PullRequests = import("../src/rpc/github-types").PullRequests
type QueueItem = import("../src/pr-queue").QueueItem
type LinearTeam = import("../src/rpc/linear-types").LinearTeamInfo
type LinearAccount = import("../src/rpc/linear-types").LinearAuth
type Login = import("../src/rpc/linear-types").LinearSignIn
type RpcMethods = typeof import("../src/rpc").Loom.methods
type GithubWrite = { ok: boolean; output: string }
type RpcInput<K extends keyof RpcMethods> = import("../src/rpc/schema-type").SchemaType<RpcMethods[K]["input"]>
type RpcResults = {
  polishText: string
  gitStage: GithubWrite
  gitUnstage: GithubWrite
  gitRevert: GithubWrite
  gitApplyPatch: GithubWrite
  gitCommit: import("../src/rpc/git-types").CommitResult
  gitDraftCommit: { ok: boolean; output: string; message: string; snapshot?: string }
  sessionTextSearch: import("../src/rpc/session-types").SessionTextSearch
  sessionTextRead: import("../src/rpc/session-types").SessionTextPreview
  gitState: { states: GitState[]; checks?: import("../src/rpc/git-types").GitCheck[] }
  gitInfo: import("../src/rpc/git-types").GitInfo
  gitNested: import("../src/rpc/git-types").NestedCheckouts
  gitFetch: { fetched: string[] }
  gitHealth: { repos: import("../src/rpc/git-types").RepoHealth[] }
  gitDiscardAll: import("../src/rpc/git-types").GitResult
  gitActivity: {
    temporary?: boolean
    entries: (import("../src/rpc/activity-types").ActivityEntry & {
      available?: boolean
      reflog?: boolean
      subject?: string
    })[]
  }
  gitInspectBackup: {
    blocked?: string
    sections: { kind: "staged" | "unstaged" | "untracked"; files: string[]; patch: string }[]
  }
  gitRestoreBackup: import("../src/rpc/git-types").GitResult
  gitBranches: import("./git-model").Branches
  gitPull: import("../src/rpc/git-types").GitResult
  gitPush: import("../src/rpc/git-types").GitResult
  gitSwitch: import("../src/rpc/git-types").GitResult
  gitMergeBase: import("../src/rpc/git-types").GitResult
  gitCommits: import("../src/rpc/git-types").BranchCommits
  gitCompare: { ahead?: number; behind?: number; branch?: string }
  gitFetchPr: import("../src/rpc/git-types").PrFetch
  gitRangeFiles: { files: import("../src/rpc/git-types").ChangedFile[]; total: number }
  gitFileDiff: import("../src/rpc/git-types").FileDiff
  gitFileImage: import("../src/rpc/git-types").FileImage
  gitChanges: import("../src/rpc/git-types").Changes
  githubPullRequestList: PullRequests
  githubRateLimit: { rate?: { remaining: number; limit: number } }
  githubPullRequestStatuses: import("../src/rpc/github-types").PullRequestStatuses
  githubBranchPullRequests: import("../src/rpc/github-types").BranchPullRequests
  githubPullRequest: import("../src/rpc/github-types").PullRequestDetails
  githubPullRequestSummary: { pr?: import("../src/rpc/github-types").PullRequestSummary }
  githubCommentPullRequest: GithubWrite
  githubReplyThread: GithubWrite
  githubResolveThread: GithubWrite
  githubEditComment: GithubWrite
  githubDeleteComment: GithubWrite
  githubSetCommentTask: GithubWrite
  githubCommitSuggestion: GithubWrite
  githubMarkReady: GithubWrite
  githubUpdateBranch: GithubWrite
  githubRerunChecks: GithubWrite & { refused?: number[] }
  githubSetPullRequestState: GithubWrite
  githubApprovePullRequest: GithubWrite
  githubRequestChanges: GithubWrite
  githubMergePullRequest: GithubWrite & { pending?: import("../src/rpc/github-types").PendingMerge }
  githubOlderConversation: import("../src/rpc/github-types").OlderConversation
  githubEarlierThreadComments: import("../src/rpc/github-types").EarlierThreadComments
  githubPrFiles: import("../src/rpc/github-types").PrFilePatches
  githubViewedFiles: GithubWrite & { files: Record<string, "VIEWED" | "UNVIEWED" | "DISMISSED"> }
  githubSetViewed: GithubWrite
  githubCommentLines: GithubWrite & { url?: string }
  githubFolderRepos: { repos: Record<string, string>; remotes?: Record<string, string[]> }
  githubSearchReviewPrs: import("../src/rpc/github-types").ReviewPrSearch
  githubReviewCheckout: import("../src/rpc/github-types").ReviewCheckout
  agentPrs: { prs: Record<string, import("../src/rpc/github-types").AgentPr[]> }
  quickActionStatus: { supported: boolean; installed: boolean }
  installQuickAction: { ok: boolean; output: string }
  linearSprintPrs: Sprint
  linearAvailable: { available: boolean }
  linearAuth: LinearAccount
  linearTeams: { status: string; teams?: LinearTeam[]; message?: string }
  linearSignIn: Login
  linearSignInStatus: { status: string; message?: string }
  linearSignInCancel: object
  linearSignInComplete: { ok: boolean; output: string }
}
interface RpcTransport {
  RpcAsync<K extends keyof RpcResults>(
    id: string,
    method: K,
    input: RpcInput<K>,
    options: { server: string; directory?: string },
  ): Promise<{ ok: boolean; json?: { output?: RpcResults[K] } }>
}
type Rpc = ReturnType<typeof import("./rpc").loomRpc>
type Pins = { local: string[]; global: string[] }
type Folder = {
  path: string
  name: string
  items: Item[]
  key: string
  /** When a session here was last active, globally pinned ones included. */
  latest: number
}
type Item = {
  id: string
  title: string
  updated: number
  busy?: boolean
  /** A command or other job still runs, though the agent may have finished its turn. */
  background?: boolean
  status?: SessionStatus
  pinned?: boolean
  active?: boolean
  draft?: boolean
  idle?: number
}
type LocalSession = Pick<
  Session,
  "id" | "title" | "directory" | "serverId" | "parentId" | "updated" | "status" | "projectId"
> & {
  busy?: boolean
  background?: boolean
  started?: number
  idle?: number
}
type Project = { id: string; name: string; canonical: string; directories: string[]; active: number }
type SessionRecord = {
  id: string
  title: string
  directory: string
  projectID: string
  updated: number
  busy?: number
  idle?: number
  viewed?: number
  failed?: boolean
  empty: boolean
  providerID?: string
  modelID?: string
}
type Snapshot = {
  sessions: SessionRecord[]
  projects: Project[]
  git: GitState[]
  prs: (BranchPr & { directory: string })[]
}
type FolderGroup = import("../src/folder-groups").FolderGroup
type TreeRow = {
  key: string
  group: Folder
  item?: Item
  open?: boolean
  more?: number
  hiddenWaiting?: boolean
  hiddenFailed?: boolean
  hiddenUnread?: number
  canReduce?: boolean
  collection?: FolderGroup
  rail?: FolderGroup["color"]
  /** The id of the folder group this row belongs to. */
  member?: string
  global?: boolean
  flat?: boolean
}
type TreeOptions = ReturnType<ReturnType<typeof import("./preferences").preferences>["options"]> & {
  prs?: Map<string, BranchPr>
  /** Folders shown again whose Git status isn't known yet. */
  restored?: Set<string>
  only?: string
  hideIdle?: boolean
  hideEmpty?: boolean
  cutoff?: number
  ignore: { changes: boolean; ahead: boolean }
  current?: string
  held?: { id: string; rank: number }
  unread: Set<string>
  limits: Map<string, number>
}
type Groups = { groups: Folder[]; pinned: { group: Folder; item: Item }[] }
type TreeData = ReturnType<typeof import("./data").createData>
type TreeView = ReturnType<typeof import("./tree").createTree>
