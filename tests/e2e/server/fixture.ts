// The projects, folders and sessions the end-to-end suite runs against, rebuilt in fresh directories for every test.
// Folder names are fixed (`web`, `web-login`, `api`), so the sidebar shows the same names in every run.
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { fakeGh, type GhRule } from "../../support/fake-gh"
import { git, openRepo, tempDir } from "../../support/git-fixture"

export type FixtureProject = { id: string; name: string; canonical: string; worktrees: string[] }
export type FixtureSession = {
  id: string
  title: string
  projectID: string
  directory: string
  /** Minutes before the fixture was built that the session last worked. */
  minutesAgo: number
}
export type Fixture = {
  root: string
  folders: { web: string; login: string; api: string; docs: string }
  projects: FixtureProject[]
  sessions: FixtureSession[]
  /** The pull request of `web-login`'s branch, as the fake `gh` reports it. */
  pr: { repo: string; number: number; title: string; branch: string }
  builtAt: number
}

const write = (directory: string, files: Record<string, string>) => {
  const repo = openRepo(directory)
  for (const [file, text] of Object.entries(files)) repo.write(file, text)
}
const commitAll = (directory: string, message: string) => {
  git(directory, "add", "-A")
  git(directory, "commit", "-q", "-m", message)
  return git(directory, "rev-parse", "HEAD")
}
const lines = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `export const ${prefix}${i} = ${i}`).join("\n") + "\n"

export const PR = { repo: "acme/web", number: 7, title: "Add login form", branch: "feature/login" }

export function buildFixture(): Fixture {
  // Git reports real paths, so the folders are named by theirs (macOS's temp directory sits behind a symlink).
  const root = realpathSync(tempDir("e2e"))
  const web = join(root, "web")
  const login = join(root, "web-login")
  const api = join(root, "api")

  // A bare origin under a `github.com/<owner>/<repo>.git` path: the plugin reads the GitHub repo from the remote URL,
  // and git still fetches and pushes it as a local folder.
  const webOrigin = join(root, "remotes", "github.com", "acme", "web.git")
  mkdirSync(webOrigin, { recursive: true })
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", webOrigin], { stdio: "pipe" })
  mkdirSync(web)
  git(web, "init", "-q", "-b", "main")
  write(web, {
    "README.md": "# Web\n\nThe storefront.\n",
    "src/app.ts": lines("app", 12),
    "src/login.ts": lines("login", 8),
  })
  const base = commitAll(web, "Initial commit")
  git(web, "remote", "add", "origin", webOrigin)
  git(web, "push", "-q", "-u", "origin", "main")

  git(web, "worktree", "add", "-q", "-b", PR.branch, login)
  write(login, { "src/login.ts": lines("login", 8) + "export const form = 'login'\n" })
  const head = commitAll(login, "Add login form")
  git(login, "push", "-q", "-u", "origin", PR.branch)
  // Working-copy changes: an edited file and a new one.
  write(login, {
    "src/app.ts": lines("app", 12).replace("export const app3 = 3", "export const app3 = 'three'"),
    "src/session.ts": "export const session = { user: 'alice' }\n",
  })

  // A project whose remote isn't on GitHub, one commit behind its upstream.
  const apiOrigin = join(root, "remotes", "local", "api.git")
  mkdirSync(apiOrigin, { recursive: true })
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", apiOrigin], { stdio: "pipe" })
  const apiUpstream = join(root, "remotes", "api-upstream")
  mkdirSync(apiUpstream)
  git(apiUpstream, "init", "-q", "-b", "main")
  write(apiUpstream, { "README.md": "# API\n", "src/server.ts": lines("server", 6) })
  commitAll(apiUpstream, "Initial commit")
  git(apiUpstream, "remote", "add", "origin", apiOrigin)
  git(apiUpstream, "push", "-q", "-u", "origin", "main")
  execFileSync("git", ["clone", "-q", apiOrigin, api], { stdio: "pipe" })
  write(apiUpstream, { "src/timeout.ts": "export const timeoutMs = 30_000\n" })
  commitAll(apiUpstream, "Raise the request timeout")
  git(apiUpstream, "push", "-q", "origin", "main")
  git(api, "fetch", "-q", "origin")

  // A project whose local commit and its upstream's newer one change the same line: pulling it stops on a conflict.
  const docs = join(root, "docs")
  const docsOrigin = join(root, "remotes", "local", "docs.git")
  mkdirSync(docsOrigin, { recursive: true })
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", docsOrigin], { stdio: "pipe" })
  const docsUpstream = join(root, "remotes", "docs-upstream")
  mkdirSync(docsUpstream)
  git(docsUpstream, "init", "-q", "-b", "main")
  write(docsUpstream, { "guide.md": "# Guide\n\nInstall with npm.\n" })
  commitAll(docsUpstream, "Initial commit")
  git(docsUpstream, "remote", "add", "origin", docsOrigin)
  git(docsUpstream, "push", "-q", "-u", "origin", "main")
  execFileSync("git", ["clone", "-q", docsOrigin, docs], { stdio: "pipe" })
  git(docs, "config", "pull.rebase", "false")
  write(docsUpstream, { "guide.md": "# Guide\n\nInstall with bun.\n" })
  commitAll(docsUpstream, "Recommend bun")
  git(docsUpstream, "push", "-q", "origin", "main")
  write(docs, { "guide.md": "# Guide\n\nInstall with pnpm.\n" })
  commitAll(docs, "Recommend pnpm")
  git(docs, "fetch", "-q", "origin")

  setGhRules(head, base)

  return {
    root,
    folders: { web, login, api, docs },
    projects: [
      { id: "prj_web", name: "web", canonical: web, worktrees: [login] },
      { id: "prj_api", name: "api", canonical: api, worktrees: [] },
      { id: "prj_docs", name: "docs", canonical: docs, worktrees: [] },
    ],
    sessions: [
      { id: "ses_login_form", title: "Build the login form", projectID: "prj_web", directory: login, minutesAgo: 5 },
      { id: "ses_login_copy", title: "Polish error copy", projectID: "prj_web", directory: login, minutesAgo: 90 },
      { id: "ses_readme", title: "Update the readme", projectID: "prj_web", directory: web, minutesAgo: 180 },
      {
        id: "ses_timeout",
        title: "Investigate request timeouts",
        projectID: "prj_api",
        directory: api,
        minutesAgo: 30,
      },
      { id: "ses_client", title: "Refactor the HTTP client", projectID: "prj_api", directory: api, minutesAgo: 2000 },
      { id: "ses_guide", title: "Rewrite the install guide", projectID: "prj_docs", directory: docs, minutesAgo: 600 },
    ],
    pr: PR,
    builtAt: Date.now(),
  }
}

/** GitHub as the fake `gh` answers it: one open pull request for `web-login`'s branch, approved, with one check. */
function setGhRules(head: string, base: string) {
  const now = Date.now()
  const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString()
  const actor = (login: string) => ({ login, __typename: "User", avatarUrl: "", url: `https://github.com/${login}` })
  const branchPr = {
    id: "PR_kwDOweb7",
    number: PR.number,
    title: PR.title,
    url: `https://github.com/${PR.repo}/pull/${PR.number}`,
    state: "OPEN",
    isDraft: false,
    viewerDidAuthor: true,
    updatedAt: iso(10),
    baseRefName: "main",
    headRefOid: head,
    baseRefOid: base,
    reviewDecision: "APPROVED",
    mergeStateStatus: "CLEAN",
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    reviewThreads: { nodes: [] },
    latestOpinionatedReviews: { nodes: [{ state: "APPROVED" }] },
    comments: { nodes: [] },
    reviews: { nodes: [] },
  }
  const repoBlock = {
    defaultBranchRef: { name: "main" },
    // The branch query's aliases follow folder order; `main` is the default branch and is skipped either way.
    b0: { nodes: [branchPr] },
    b1: { nodes: [branchPr] },
  }
  const details = {
    viewer: { login: "alice" },
    repository: {
      viewerPermission: "WRITE",
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: false,
      viewerDefaultMergeMethod: "SQUASH",
      deleteBranchOnMerge: true,
      pullRequest: {
        isMergeQueueEnabled: false,
        id: branchPr.id,
        number: PR.number,
        title: PR.title,
        url: branchPr.url,
        isDraft: false,
        state: "OPEN",
        createdAt: iso(120),
        updatedAt: iso(10),
        headRefName: PR.branch,
        baseRefName: "main",
        isCrossRepository: false,
        headRepositoryOwner: { login: "acme" },
        additions: 1,
        deletions: 0,
        changedFiles: 1,
        reviewDecision: "APPROVED",
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        viewerDidAuthor: true,
        viewerCanUpdateBranch: false,
        viewerCanUpdate: true,
        viewerCanClose: true,
        viewerCanReopen: false,
        viewerLatestReview: null,
        body: "Adds the login form to the storefront.",
        headRefOid: head,
        baseRefOid: base,
        author: { ...actor("alice"), name: "Alice" },
        latestOpinionatedReviews: {
          nodes: [
            {
              author: { ...actor("bob"), name: "Bob" },
              state: "APPROVED",
              submittedAt: iso(20),
              authorCanPushToRepository: true,
              onBehalfOf: { nodes: [] },
            },
          ],
        },
        latestReviews: {
          nodes: [
            {
              author: { ...actor("bob"), name: "Bob" },
              state: "APPROVED",
              submittedAt: iso(20),
              onBehalfOf: { nodes: [] },
            },
          ],
        },
        dismissals: { nodes: [] },
        reviewRequests: { nodes: [] },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  state: "SUCCESS",
                  contexts: {
                    nodes: [
                      {
                        __typename: "CheckRun",
                        databaseId: 501,
                        checkSuite: { workflowRun: { databaseId: 900 } },
                        name: "build-and-test",
                        status: "COMPLETED",
                        conclusion: "SUCCESS",
                        detailsUrl: "https://github.com/acme/web/actions/runs/900/job/501",
                        startedAt: iso(40),
                        completedAt: iso(38),
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
        comments: {
          pageInfo: { hasPreviousPage: false, startCursor: null },
          nodes: [
            {
              id: "IC_1",
              author: actor("carol"),
              body: "Could the form remember the last email used?",
              createdAt: iso(60),
              lastEditedAt: null,
              url: `${branchPr.url}#issuecomment-1`,
              viewerCanUpdate: false,
              viewerCanDelete: false,
            },
          ],
        },
        reviews: {
          pageInfo: { hasPreviousPage: false, startCursor: null },
          nodes: [
            {
              id: "PRR_1",
              author: actor("bob"),
              state: "APPROVED",
              body: "Looks good to me, nice and small.",
              submittedAt: iso(20),
              lastEditedAt: null,
              url: `${branchPr.url}#pullrequestreview-1`,
              viewerCanUpdate: false,
            },
          ],
        },
        reviewThreads: { nodes: [] },
      },
    },
  }
  const listed = {
    id: branchPr.id,
    number: PR.number,
    title: PR.title,
    url: branchPr.url,
    isDraft: false,
    updatedAt: branchPr.updatedAt,
    headRefName: PR.branch,
    baseRefName: "main",
    isCrossRepository: false,
    reviewDecision: "APPROVED",
    author: { login: "alice" },
    reviewRequests: { nodes: [{ requestedReviewer: { login: "reviewer" } }] },
    repository: { nameWithOwner: PR.repo },
    comments: { totalCount: 1 },
    reviewThreads: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
  }
  const rules: GhRule[] = [
    // The PR lists: the user's own (with the full query's keys too) and those waiting on their review.
    {
      args: ["/^q=.*author:@me/"],
      json: {
        data: {
          viewer: { login: "alice" },
          search: { nodes: [listed] },
          mine: { nodes: [listed] },
          requested: { nodes: [] },
        },
      },
    },
    { args: ["/^q=.*review-requested:@me/"], json: { data: { viewer: { login: "alice" }, search: { nodes: [] } } } },
    {
      args: ["/^query=query\\(\\$ids/"],
      json: {
        data: {
          nodes: [
            {
              id: branchPr.id,
              reviewDecision: "APPROVED",
              mergeStateStatus: "CLEAN",
              commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
            },
          ],
        },
      },
    },
    {
      args: ["/^query=query \\{ viewer \\{ login \\} r0: repository/"],
      json: { data: { viewer: { login: "alice" }, r0: repoBlock } },
    },
    { args: ["/viewerLatestReview/"], json: { data: details } },
    // The short read of the same PR, which Merge repeats just before it starts.
    { args: ["/^query=query\\(\\$owner[^]*isCrossRepository/"], json: { data: details } },
    {
      args: ["/^head=refs\\/pull\\/\\d+\\/head$/"],
      json: { data: { repository: { pullRequest: { baseRef: { compare: { behindBy: 0 } } } } } },
    },
    {
      args: ["/viewerViewedState/"],
      json: {
        data: {
          repository: {
            pullRequest: {
              files: {
                nodes: [{ path: "src/login.ts", viewerViewedState: "UNVIEWED" }],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        },
      },
    },
  ]
  fakeGh(rules)
}
