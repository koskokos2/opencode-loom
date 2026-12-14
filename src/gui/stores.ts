import { Store } from "@opencode/plugin/gui"
import { Schema } from "effect"

const scrollSpotFields = {
  path: Schema.optional(Schema.String),
  offset: Schema.Number,
  top: Schema.Number,
  line: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals(["context", "add", "del"]),
      old: Schema.optional(Schema.Number),
      new: Schema.optional(Schema.Number),
      hash: Schema.Number,
    }),
  ),
  lineOffset: Schema.optional(Schema.Number),
}
export const DEFAULT_DIFF_CONTEXT_LINES = 3
export const DIALOG_TABS = ["all", "active", "new", "prs", "messages"] as const
// "Clear sidebar search" choices: at once, after a delay, or never.
export const SEARCH_CLEAR_CHOICES = ["open", "10s", "30s", "1m", "never"] as const

/** What the plugin saves across restarts, by store. */
export const pluginStores = {
  tree: Store.global(Schema.Struct({ collapsed: Schema.Array(Schema.String) }), { collapsed: [] }),
  // The last loaded sessions, projects, folder git states and branch pull requests, drawn at startup until fresh
  // ones arrive.
  snapshot: Store.global(
    Schema.Struct({
      sessions: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          title: Schema.String,
          projectID: Schema.String,
          directory: Schema.String,
          updated: Schema.Number,
          idle: Schema.optional(Schema.Number),
          viewed: Schema.optional(Schema.Number),
          busy: Schema.optional(Schema.Number),
          empty: Schema.Boolean,
          providerID: Schema.optional(Schema.String),
          modelID: Schema.optional(Schema.String),
        }),
      ),
      projects: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          canonical: Schema.String,
          active: Schema.Number,
          directories: Schema.Array(Schema.String),
        }),
      ),
      git: Schema.Array(
        Schema.Struct({
          directory: Schema.String,
          branch: Schema.optional(Schema.String),
          head: Schema.optional(Schema.String),
          behind: Schema.optional(Schema.Number),
          upstream: Schema.optional(Schema.String),
          base: Schema.optional(Schema.String),
          baseBehind: Schema.optional(Schema.Number),
          ahead: Schema.optional(Schema.Number),
          tracking: Schema.optional(Schema.String),
          changes: Schema.Number,
          unstaged: Schema.optional(Schema.Number),
          watched: Schema.Boolean,
        }),
      ),
      prs: Schema.Array(
        Schema.Struct({
          directory: Schema.String,
          repo: Schema.String,
          branch: Schema.String,
          base: Schema.String,
          number: Schema.Number,
          title: Schema.String,
          url: Schema.String,
          state: Schema.Literals(["draft", "open", "merged"]),
          id: Schema.optional(Schema.String),
          headSha: Schema.optional(Schema.String),
          baseSha: Schema.optional(Schema.String),
          review: Schema.optional(Schema.String),
          checks: Schema.optional(Schema.String),
          mergeState: Schema.optional(Schema.String),
          waiting: Schema.optional(Schema.Number),
          approvals: Schema.optional(Schema.Number),
          othersCommentedAt: Schema.optional(Schema.Number),
          byOthers: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
    { sessions: [], projects: [], git: [], prs: [] },
  ),
  left: Store.global(Schema.Struct({ mode: Schema.Literals(["replace", "above", "off"]) }), { mode: "replace" }),
  marks: Store.global(Schema.Struct({ unread: Schema.Array(Schema.String) }), { unread: [] }),
  nav: Store.global(Schema.Struct({ hidden: Schema.Boolean }), {
    hidden: true,
  }),
  // Replaced by afterCreate; read once to carry an earlier "on" over.
  settings: Store.global(Schema.Struct({ modelPicker: Schema.Boolean }), { modelPicker: false }),
  afterCreate: Store.global(Schema.Struct({ do: Schema.Literals(["nothing", "picker", "alias"]) }), {
    do: "alias",
  }),
  // The alias step's choice kept by "don't ask again", per where the step opens from; empty asks each time.
  rememberAlias: Store.global(Schema.Struct({ sidebar: Schema.String, popup: Schema.String }), {
    sidebar: "",
    popup: "",
  }),
  aliases: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          providerID: Schema.String,
          modelID: Schema.String,
          variant: Schema.String,
        }),
      ),
    }),
    { list: [] },
  ),
  // The pull request each session's PR tab shows; the most recent PR_TABS_KEPT sessions are remembered.
  prTabs: Store.global(
    Schema.Struct({
      list: Schema.Array(Schema.Struct({ session: Schema.String, repo: Schema.String, number: Schema.Number })),
    }),
    { list: [] },
  ),
  prQueueViews: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          key: Schema.String,
          query: Schema.String,
          sources: Schema.Array(Schema.Literals(["mine", "requested", "activity", "sprint"])),
          sort: Schema.Literals(["priority", "latest", "oldest"]),
          collapsed: Schema.Array(Schema.String),
          width: Schema.optional(Schema.Number),
          top: Schema.Number,
          selected: Schema.optional(Schema.Struct({ repo: Schema.String, number: Schema.Number })),
        }),
      ),
    }),
    { list: [] },
  ),
  // What each PR tab last showed: the PR, the tab in front and how far it was scrolled, keyed by session and tab.
  prTabViews: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          key: Schema.String,
          pr: Schema.String,
          tab: Schema.String,
          spots: Schema.Array(
            Schema.Struct({
              tab: Schema.String,
              anchor: Schema.optional(Schema.String),
              offset: Schema.Number,
              top: Schema.Number,
            }),
          ),
        }),
      ),
    }),
    { list: [] },
  ),
  // Where each session's Changes diff was scrolled, keyed by session and folder, with a spot for each view. The
  // spot outside `views` is the one last saved, which entries saved before views had their own are limited to.
  changesScroll: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          key: Schema.String,
          ...scrollSpotFields,
          views: Schema.optional(Schema.Array(Schema.Struct({ view: Schema.String, ...scrollSpotFields }))),
        }),
      ),
    }),
    { list: [] },
  ),
  // When each session was last on screen, so it ranks as recent after a restart too.
  viewedAt: Store.global(
    Schema.Struct({ list: Schema.Array(Schema.Struct({ key: Schema.String, at: Schema.Number })) }),
    { list: [] },
  ),
  // Loom's side tabs of each session whose tab closed, in strip order, with the one that was on screen; put back
  // when the session's tab opens again.
  closedPanels: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          session: Schema.String,
          ids: Schema.Array(Schema.String),
          selected: Schema.optional(Schema.String),
        }),
      ),
    }),
    { list: [] },
  ),
  // The folder each session's Changes tab for a PR reads it from, keyed by session and PR; "" is GitHub's own diff.
  prChangesSources: Store.global(
    Schema.Struct({ list: Schema.Array(Schema.Struct({ key: Schema.String, directory: Schema.String })) }),
    { list: [] },
  ),
  // The details of each PR with a Changes tab, as last read from GitHub; the most recent PR_DETAILS_KEPT are kept.
  prDetails: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          repo: Schema.String,
          number: Schema.Number,
          branch: Schema.String,
          base: Schema.String,
          title: Schema.String,
          url: Schema.String,
          id: Schema.optional(Schema.String),
          headSha: Schema.optional(Schema.String),
          baseSha: Schema.optional(Schema.String),
        }),
      ),
    }),
    { list: [] },
  ),
  marquee: Store.global(Schema.Struct({ enabled: Schema.Boolean }), { enabled: true }),
  polishButton: Store.global(Schema.Struct({ enabled: Schema.Boolean }), { enabled: true }),
  layout: Store.global(Schema.Struct({ by: Schema.Literals(["folders", "sessions"]) }), { by: "folders" }),
  branchLine: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
  gitLine: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
  activityTime: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: false }),
  agentPreview: Store.global(Schema.Struct({ mode: Schema.Literals(["hover", "click", "off"]) }), { mode: "hover" }),
  activityStrip: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
  stripStyle: Store.global(Schema.Struct({ by: Schema.Literals(["marks", "counts"]) }), { by: "marks" }),
  // "Hide idle sessions" in the sidebar filter.
  idleSessions: Store.global(Schema.Struct({ hide: Schema.Boolean }), { hide: false }),
  // How long a session must be inactive to count as idle; 0 is as soon as it's read.
  idleAfter: Store.global(Schema.Struct({ days: Schema.Number }), { days: 0 }),
  // "Hide idle folders" in the sidebar filter.
  idleFolders: Store.global(Schema.Struct({ hide: Schema.Boolean }), { hide: false }),
  // Changes and commits to push that "Hide idle folders" looks past. Kept apart from idleFolders so its saved value
  // still decodes.
  idleFolderIgnore: Store.global(Schema.Struct({ changes: Schema.Boolean, ahead: Schema.Boolean }), {
    changes: false,
    ahead: false,
  }),
  folderSize: Store.global(Schema.Struct({ px: Schema.Number }), { px: 14 }),
  openIn: Store.global(Schema.Struct({ app: Schema.String }), { app: "auto" }),
  folderOrder: Store.global(Schema.Struct({ by: Schema.Literals(["name", "recent"]) }), { by: "name" }),
  // Folders the sidebar lists together under a coloured rail; see folder-groups.ts.
  folderGroups: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          icon: Schema.optional(Schema.String),
          showName: Schema.optional(Schema.Boolean),
          // A string, so a colour later removed from the palette doesn't fail the whole list's load.
          color: Schema.String,
          members: Schema.Array(Schema.String),
          created: Schema.Number,
        }),
      ),
    }),
    { list: [] },
  ),
  // Offers to group folders on the same branch; branches whose offer got Not now aren't offered again.
  groupSuggestions: Store.global(Schema.Struct({ enabled: Schema.Boolean, dismissed: Schema.Array(Schema.String) }), {
    enabled: true,
    dismissed: [],
  }),
  sessionOrder: Store.global(Schema.Struct({ by: Schema.Literals(["recent", "status"]) }), { by: "recent" }),
  sidebarSearchClear: Store.global(Schema.Struct({ after: Schema.Literals(SEARCH_CLEAR_CHOICES) }), {
    after: "open",
  }),
  // Searches a session was opened from, newest first; ↑ in the empty sidebar search box brings them back.
  sidebarSearchHistory: Store.global(Schema.Struct({ queries: Schema.Array(Schema.String) }), { queries: [] }),
  afterArchive: Store.global(Schema.Struct({ go: Schema.Literals(["previous", "next", "stay"]) }), {
    go: "previous",
  }),
  perFolder: Store.global(Schema.Struct({ count: Schema.Number }), { count: 5 }),
  checkpoints: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          directory: Schema.String,
          at: Schema.Number,
          head: Schema.String,
          branch: Schema.String,
          changes: Schema.Number,
          pr: Schema.String,
          revision: Schema.String,
          checks: Schema.String,
          review: Schema.String,
          comments: Schema.Number,
          waiting: Schema.Number,
        }),
      ),
    }),
    { list: [] },
  ),
  snoozed: Store.global(
    Schema.Struct({
      list: Schema.Array(Schema.Struct({ key: Schema.String, version: Schema.String, until: Schema.Number })),
    }),
    { list: [] },
  ),
  popupTab: Store.global(Schema.Struct({ open: Schema.Literals(["last", "all", "active"]) }), { open: "last" }),
  // Kept apart from popupTab so its saved value still decodes.
  popupLast: Store.global(Schema.Struct({ tab: Schema.Literals(DIALOG_TABS) }), { tab: "all" }),
  popupTabVisibility: Store.global(Schema.Struct({ hidden: Schema.Array(Schema.Literals(DIALOG_TABS)) }), {
    hidden: [],
  }),
  // How many pop-up visits used the keyboard; the shortcut footer shows until POPUP_HINT_USES.
  popupHints: Store.global(Schema.Struct({ uses: Schema.Number }), { uses: 0 }),
  shiftTab: Store.global(Schema.Struct({ enabled: Schema.Boolean }), { enabled: true }),
  // What happens when the agent creates a pull request: open it in the session's PR panel, offer it in a pill above
  // the message box, or nothing. A PR the agent is asked to show always opens.
  agentPrs: Store.global(Schema.Struct({ mode: Schema.Literals(["open", "suggest", "off"]) }), { mode: "open" }),
  // The PRs tab's Sprint list, offered while a Linear MCP server is connected.
  sprintPrs: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
  // Linear team ids left out of the Sprint list; teams the user joins later show by default.
  sprintTeams: Store.global(Schema.Struct({ hidden: Schema.Array(Schema.String) }), { hidden: [] }),
  // Agent PR offers already dealt with (opened, picked from the pill, or dismissed), by session and offer time.
  agentPrsHandled: Store.global(
    Schema.Struct({ list: Schema.Array(Schema.Struct({ session: Schema.String, at: Schema.Number })) }),
    { list: [] },
  ),
  // Minutes between background fetches of each repo; 0 turns fetching off.
  fetch: Store.global(Schema.Struct({ minutes: Schema.Number }), { minutes: 3 }),
  // Repository maintenance reminders, and the branch and stash counts above which they show.
  maintenance: Store.global(
    Schema.Struct({ enabled: Schema.Boolean, branches: Schema.Number, stashes: Schema.Number }),
    { enabled: true, branches: 300, stashes: 50 },
  ),
  // Repositories (by common git dir) whose reminder was muted; they stay quiet until unmuted in settings.
  maintenanceMuted: Store.global(Schema.Struct({ repos: Schema.Array(Schema.String) }), { repos: [] }),
  // When each repository's reminder last showed, so a closed one comes back no sooner than a day later.
  maintenanceShown: Store.global(
    Schema.Struct({ list: Schema.Array(Schema.Struct({ repo: Schema.String, at: Schema.Number })) }),
    { list: [] },
  ),
  changesView: Store.global(Schema.Struct({ files: Schema.Boolean }), {
    files: true,
  }),
  changesTree: Store.global(Schema.Struct({ width: Schema.Number }), {
    width: 0,
  }),
  changesPrefs: Store.global(
    Schema.Struct({
      layout: Schema.Literals(["unified", "split"]),
      wrap: Schema.Boolean,
      ignoreWhitespace: Schema.Boolean,
    }),
    { layout: "unified", wrap: false, ignoreWhitespace: false },
  ),
  changesContext: Store.global(Schema.Struct({ lines: Schema.Number }), { lines: DEFAULT_DIFF_CONTEXT_LINES }),
  changesImage: Store.global(Schema.Struct({ mode: Schema.Literals(["side", "swipe", "onion"]) }), {
    mode: "side",
  }),
  // `open` is the commit box in the file list; `docked` the one under the diffs when the list is hidden.
  changesCommit: Store.global(Schema.Struct({ open: Schema.Boolean, docked: Schema.optional(Schema.Boolean) }), {
    open: true,
  }),
  // The PR panel's "Files with comments" list, shown or hidden for every PR.
  prFilesRail: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
  // Per PR (`owner/repo#number`): when its comments were last marked seen, and comments seen individually since
  // (posted from Loom or acted on). `own` keeps its original name so saved state carries over. The most recent
  // PR_SEEN_KEPT PRs are remembered.
  prSeen: Store.global(
    Schema.Struct({
      list: Schema.Array(Schema.Struct({ key: Schema.String, at: Schema.Number, own: Schema.Array(Schema.String) })),
    }),
    { list: [] },
  ),
  // Per PR (`owner/repo#number`): the conversation comments marked read, each with when it was marked, so a later
  // edit makes it unread again. The most recent PR_SEEN_KEPT PRs are remembered.
  convoRead: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          key: Schema.String,
          read: Schema.Array(Schema.Struct({ id: Schema.String, at: Schema.Number })),
        }),
      ),
    }),
    { list: [] },
  ),
  // Per PR: unread conversation comments as of the PR panel's last load, for the PRs tab and PR tooltips.
  convoUnread: Store.global(
    Schema.Struct({ list: Schema.Array(Schema.Struct({ key: Schema.String, count: Schema.Number })) }),
    { list: [] },
  ),
  // Per PR: the newest conversation comment the PR panel has loaded (0 when it had none), so the sidebar can tell
  // when someone commented on a PR since, or on one never opened there.
  convoLatest: Store.global(
    Schema.Struct({ list: Schema.Array(Schema.Struct({ key: Schema.String, at: Schema.Number })) }),
    { list: [] },
  ),
  // The folder each project's last PR review used, offered first next time.
  reviewFolders: Store.global(
    Schema.Struct({ list: Schema.Array(Schema.Struct({ project: Schema.String, directory: Schema.String })) }),
    { list: [] },
  ),
  // The merge method last used in each repo.
  mergeMethods: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({ repo: Schema.String, method: Schema.Literals(["merge", "squash", "rebase"]) }),
      ),
    }),
    { list: [] },
  ),
  // The branch update method last chosen in each repo.
  updateMethods: Store.global(
    Schema.Struct({
      list: Schema.Array(Schema.Struct({ repo: Schema.String, method: Schema.Literals(["merge", "rebase"]) })),
    }),
    { list: [] },
  ),
  // The user's versions of agent prompts, by the i18n key of each default; prompts not listed use the default.
  // `base` is the default the user edited from, so a newer built-in default can be flagged.
  prompts: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({ key: Schema.String, text: Schema.String, base: Schema.optional(Schema.String) }),
      ),
    }),
    { list: [] },
  ),
  // Which changes each session's Git changes panel shows; `commit` is "all", a commit id, or "" for the working copy.
  // The most recent CHANGES_VIEWS_KEPT sessions are remembered.
  changesModes: Store.global(
    Schema.Struct({
      list: Schema.Array(
        Schema.Struct({
          session: Schema.String,
          mode: Schema.Literals(["unstaged", "staged", "all"]),
          commit: Schema.String,
          turn: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
    { list: [] },
  ),
  // Sessions whose side panel shows at full width, restored on return. The most recent CHANGES_VIEWS_KEPT are
  // remembered.
  expandedSessions: Store.global(Schema.Struct({ list: Schema.Array(Schema.String) }), { list: [] }),
  // The base branch of PRs checked out with Review PR, per folder and branch, so Changes compares against it.
  reviewBases: Store.global(
    Schema.Struct({
      list: Schema.Array(Schema.Struct({ directory: Schema.String, branch: Schema.String, base: Schema.String })),
    }),
    { list: [] },
  ),
  folders: Store.global(Schema.Struct({ hidden: Schema.Array(Schema.String) }), { hidden: [] }),
  pins: Store.global(
    Schema.Struct({
      local: Schema.Array(Schema.String),
      global: Schema.Array(Schema.String),
    }),
    {
      local: [],
      global: [],
    },
  ),
}

export const CHANGES_VIEWS_KEPT = 100
