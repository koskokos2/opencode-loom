import { beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import type { Context } from "@opencode/plugin/gui"
import { createRemoteFolders } from "../../src/gui/prs/remote-folders"
import type { PrPanelDeps } from "../../src/pr-panel/deps"
import { onPrBranch } from "../../src/pr-panel/pr-branch"
import type { Details } from "../../src/pr-panel/types"
import { createAskAgent } from "../../src/pr-panel/view/ask-agent"
import type { GitState } from "../../src/rpc/git-types"
import type { PullRequest, ReviewThread } from "../../src/rpc/github-types"

const native = require("../../gui/pr-repo.js") as { onPrBranch: typeof onPrBranch }
const { wrongBranch, unpulled } = require("../../gui/pr-blockers.js") as {
  wrongBranch: (pr: Details, git: Partial<GitState>, origin?: string | null) => string
  unpulled: (pr: Details, git: Partial<GitState>, distance?: object, origin?: string | null) => unknown
}
const { folderChecks } = require("../../gui/pr-reader.js") as {
  folderChecks: (...args: unknown[]) => (...args: unknown[]) => { otherRepo: boolean; origin?: string | null }
}

const repo = "example/demo"
const fork = "contributor/demo"
const pull = (branch: string, from?: string, base = "main") =>
  ({
    repo,
    number: 5,
    title: "Change",
    url: `https://github.com/${repo}/pull/5`,
    state: "OPEN",
    branch,
    base,
    headSha: "a".repeat(40),
    localBranch: from ? `${from}/${branch}` : branch,
    author: from ?? "me",
    fork: !!from,
    threads: [],
    checkItems: [],
  }) as unknown as Details
type Git = Partial<GitState>
const own = pull("topic")
const topic = pull("topic", "contributor")
const main = pull("main", "contributor")

const mine = { ...topic, viewerIsAuthor: true } as Details
const mainOfMine = { ...main, viewerIsAuthor: true } as Details

const cases: [string, Details, Git, string | undefined, boolean][] = [
  ["your PR on its branch", own, { branch: "topic", upstream: "origin/topic" }, repo, true],
  ["your PR on a branch never pushed from here", own, { branch: "topic" }, repo, true],
  ["your PR in a fork's clone", own, { branch: "topic", upstream: "upstream/topic" }, fork, true],
  ["another branch", own, { branch: "main", upstream: "origin/main" }, repo, false],
  ["no branch", own, {}, repo, false],
  ["Review PR", topic, { branch: "contributor/topic", tracking: `${fork}:topic` }, repo, true],
  ["Review PR of a fork's main", main, { branch: "contributor/main", tracking: `${fork}:main` }, repo, true],
  ["gh pr checkout by URL", topic, { branch: "topic", tracking: `${fork}:topic` }, repo, true],
  ["gh pr checkout of a PR ref", topic, { branch: "topic", base: "main" }, repo, true],
  ["gh pr checkout with the fork as a remote", topic, { branch: "topic", upstream: "contributor/topic" }, repo, true],
  ["another fork's branch of that name", topic, { branch: "topic", tracking: "other/demo:topic" }, repo, false],
  ["the base repository's main", main, { branch: "main", upstream: "origin/main" }, repo, false],
  [
    "the base repository's main by its old name",
    main,
    { branch: "main", upstream: "origin/main" },
    "Example/Demo",
    false,
  ],
  ["a main that tracks nothing", main, { branch: "main" }, repo, false],
  [
    "the default branch for another base",
    pull("main", "contributor", "next"),
    { branch: "main", base: "main" },
    repo,
    false,
  ],
  ["the base repository's branch of that name", topic, { branch: "topic", upstream: "origin/topic" }, repo, false],
  [
    "a branch started from the base repository's main",
    topic,
    { branch: "topic", upstream: "origin/main" },
    repo,
    false,
  ],
  ["a branch tracking the base repository by URL", topic, { branch: "topic", tracking: `${repo}:topic` }, repo, false],
  ["the fork owner's main", main, { branch: "main", upstream: "origin/main" }, "Contributor/demo", true],
  ["the fork owner's main without an upstream", main, { branch: "main" }, fork, true],
  ["the fork owner's main following upstream", main, { branch: "main", upstream: "upstream/main" }, fork, false],
  ["the fork owner's topic", topic, { branch: "topic", upstream: "origin/topic" }, fork, true],
  [
    "your branch from the base's main, pushed to the fork by name",
    mine,
    { branch: "topic", upstream: "origin/main", pushes: "" },
    repo,
    true,
  ],
  [
    "someone else's PR on a branch like that",
    topic,
    { branch: "topic", upstream: "origin/main", pushes: "" },
    repo,
    false,
  ],
  [
    "your own PR from main on the base's main",
    mainOfMine,
    { branch: "main", upstream: "origin/other", pushes: "" },
    repo,
    false,
  ],
  [
    "a branch from the base's main that pushes to the fork",
    topic,
    { branch: "topic", upstream: "origin/main", pushes: `${fork}:topic` },
    repo,
    true,
  ],
  [
    "your branch that would push to the base",
    mine,
    { branch: "topic", upstream: "origin/main", pushes: `${repo}:main` },
    repo,
    false,
  ],
  [
    "your branch that would make a new one in the base",
    mine,
    { branch: "topic", upstream: "origin/main", pushes: `${repo}:topic` },
    repo,
    false,
  ],
  [
    "a main that pushes to the fork",
    main,
    { branch: "main", upstream: "origin/main", pushes: `${fork}:main` },
    repo,
    true,
  ],
  [
    "another fork's branch of that name on a named remote",
    topic,
    { branch: "topic", upstream: "fork/topic", pushes: "me/demo:topic" },
    repo,
    false,
  ],
  [
    "the fork behind an SSH alias",
    topic,
    { branch: "topic", upstream: "origin/topic", pushes: `${fork}:topic` },
    undefined,
    true,
  ],
  [
    "the base behind an SSH alias",
    topic,
    { branch: "topic", upstream: "origin/topic", pushes: `${repo}:topic` },
    undefined,
    false,
  ],
  ["a stranger's main in your fork", main, { branch: "main", upstream: "origin/main" }, "me/demo", false],
]

test.each(cases)("both versions agree about %s", (_name, pr, git, origin, expected) => {
  expect(onPrBranch(pr, git, origin)).toBe(expected)
  expect(native.onPrBranch(pr, git, origin)).toBe(expected)
  expect(wrongBranch(pr, { ...git, head: "b" }, origin)).toBe(expected ? "" : (git.branch ?? ""))
})

test("a list, which only knows the author, still finds a PR from an organization's fork", () => {
  const listed = { ...topic, localBranch: undefined, author: "me" }
  for (const [git, origin] of [
    [{ branch: "topic", tracking: "org/demo:topic" }, repo],
    [{ branch: "topic", upstream: "origin/topic" }, "org/demo"],
  ] as [Git, string][])
    expect([onPrBranch(listed, git, origin), native.onPrBranch(listed, git, origin)]).toEqual([true, true])
  const shared = { ...listed, branch: "main" }
  expect(onPrBranch(shared, { branch: "main", upstream: "origin/main" }, repo)).toBe(false)
})

test("a list doesn't take your own fork's main for a stranger's", () => {
  const listed = { ...main, localBranch: undefined }
  const git = { branch: "main", upstream: "origin/main", pushes: "me/demo:main" }
  expect([onPrBranch(listed, git, repo), native.onPrBranch(listed, git, repo)]).toEqual([false, false])
})

test("a branch that follows main offers no Pull, which would bring in main", () => {
  const git = { branch: "topic", head: "b", upstream: "origin/main", pushes: "", ahead: 1, behind: 2 }
  expect(wrongBranch(mine, git, repo)).toBe("")
  expect(unpulled(mine, git, undefined, repo)).toBeUndefined()
  expect(unpulled(mine, { ...git, upstream: "fork/topic", pushes: `${fork}:topic` }, undefined, repo)).toEqual({
    count: 2,
  })
})

test("the base repository's main offers Checkout instead of Pull for a fork's main", () => {
  const git = { branch: "main", head: "b", upstream: "origin/main", ahead: 0, behind: 2 }
  expect(wrongBranch(main, git, repo)).toBe("main")
  expect(unpulled(main, git, undefined, repo)).toBeUndefined()
  expect(unpulled(main, git, undefined, fork)).toEqual({ count: 2 })
  // Nothing is said until the folder's repository is known.
  expect(wrongBranch(main, git, null)).toBe("")
})

describe("Fix in 2.5", () => {
  let sent: string[] = []
  let toasts: string[] = []
  let session = "one"
  beforeEach(() => {
    sent = []
    toasts = []
    session = "one"
  })
  const agent = (git: Git, reply: () => Promise<unknown>) => {
    const box = {
      delivery: () => true,
      quotable: () => true,
      attach: (quote: { comment: string }) => sent.push(quote.comment),
      send: () => {},
    }
    const deps = {
      rpc: () => ({ githubFolderRepos: reply }),
      prompt: (key: string, vars?: object) => key + JSON.stringify(vars),
      branchOf: () => git.branch,
      gitStateOf: () => git,
    }
    return createAskAgent({
      ctx: {
        id: "loom",
        screen: { current: () => ({ composer: box }) },
        t: (key: string) => key,
        toast: { show: ({ title }: { title: string }) => toasts.push(title) },
      } as unknown as Context,
      deps: deps as unknown as PrPanelDeps,
      markThreadsSeen: () => {},
      props: {
        get sessionID() {
          return session
        },
        directory: "/work",
      },
      copiedPath: () => undefined,
      setCopiedBranch: () => {},
      setCopiedPath: () => {},
    } as unknown as Parameters<typeof createAskAgent>[0])
  }
  const remotes =
    (origin: string, all = [origin]) =>
    async () => ({
      repos: { "/work": origin },
      remotes: { "/work": all },
    })
  const thread = { id: "T", path: "a.ts", line: 1, comments: [] } as unknown as ReviewThread
  const comment = { id: "C", author: "a", url: "", body: "Hi" } as never
  const fixes = (ask: ReturnType<typeof agent>, pr: Details) => [
    () => ask.ask(pr, [thread], "fix"),
    () => ask.askConversation(pr, comment, "fix"),
    () => ask.fixCi(pr, [{ name: "unit", status: "fail" }] as never),
    () => ask.fixConflicts(pr),
    () => ask.mergeBase({ ...pr, mergeState: "BEHIND" }),
  ]

  test("every request that ends in a push refuses the base repository's branch", async () => {
    const ask = agent({ branch: "main", upstream: "origin/main" }, remotes(repo))
    for (const fix of fixes(ask, main)) fix()
    await Bun.sleep(0)
    expect(sent).toEqual([])
    expect(toasts).toEqual(Array.from({ length: 5 }, () => "pr.fixNeedsCheckout"))
    ask.ask(main, [thread])
    expect(sent).toHaveLength(1)
  })

  test("they go ahead on the PR's own branch, naming it", async () => {
    for (const [pr, git, origin, all] of [
      [own, { branch: "topic", upstream: "origin/topic" }, repo],
      [topic, { branch: "contributor/topic", tracking: `${fork}:topic` }, repo],
      [main, { branch: "main", upstream: "origin/main" }, fork, [fork, repo]],
    ] as [Details, Git, string, string[]?][]) {
      sent = []
      for (const fix of fixes(agent(git, remotes(origin, all)), pr)) fix()
      await Bun.sleep(0)
      expect(sent).toHaveLength(5)
      expect(sent.every((prompt) => prompt.includes(`"branch":"${git.branch}"`))).toBe(true)
    }
    expect(toasts).toEqual([])
  })

  test("a branch that a plain push leaves nowhere says where to push", async () => {
    const git = { branch: "topic", upstream: "origin/main", pushes: "" }
    for (const fix of fixes(agent(git, remotes(repo)), mine)) fix()
    await Bun.sleep(0)
    expect(sent).toHaveLength(5)
    expect(sent.every((prompt) => prompt.includes("pr.forkPushByName"))).toBe(true)
    const { reviewPrompt } = require("../../gui/pr-handoff.js")
    const note = "Push to `topic` on contributor's fork"
    expect(reviewPrompt(mine, "ci", true, git, [])).toContain(note)
    expect(reviewPrompt(mine, "ci", true, { ...git, pushes: `${fork}:topic` }, [])).not.toContain(note)
  })

  test("they refuse another repository's branch of that name, and still work when remotes can't be read", async () => {
    agent({ branch: "topic" }, remotes("example/other")).fixConflicts(own)
    await Bun.sleep(0)
    expect([sent.length, toasts.length]).toEqual([0, 1])
    agent({ branch: "topic" }, async () => {
      throw new Error("offline")
    }).fixConflicts(own)
    await Bun.sleep(0)
    expect([sent.length, toasts.length]).toEqual([1, 1])
  })

  test("nothing is sent once the panel shows another session", async () => {
    agent({ branch: "topic" }, remotes(repo)).fixConflicts(own)
    session = "two"
    await Bun.sleep(0)
    expect([sent, toasts]).toEqual([[], []])
  })
})

describe("opening a PR in 2.5", () => {
  const open = async (pr: Details, git: Git, origin: string) => {
    require("../support/plain-jsx")
    const { createPrLinks } = await import("../../src/gui/prs/pr-links")
    const opened: string[] = []
    const links = createPrLinks({
      prs: () => ({ status: "ok", folders: { [origin]: ["/work"] } }),
      sprint: () => undefined,
      gitStates: () => ({ "/work": git }),
      projects: () => [{ canonical: "/work", directories: ["/work"] }],
      ctx: { sessions: { current: () => ({ id: "one", directory: "/elsewhere" }) } },
      currentDialog: () => undefined,
      gitDirectories: () => ["/work"],
      gitRpc: () => undefined,
      openReview: async () => opened.push("as it is"),
      reviewPr: async () => opened.push("Review PR"),
      prQuery: () => "",
    } as unknown as Parameters<typeof createPrLinks>[0])
    await links.openRequestedPr(pr as unknown as PullRequest)
    return opened
  }
  const listed = (pr: Details) => ({ ...pr, localBranch: undefined }) as unknown as Details

  test("a fork's main goes through Review PR when the folder is on the base repository's", async () => {
    expect(await open(listed(main), { branch: "main", upstream: "origin/main" }, repo)).toEqual(["Review PR"])
    expect(await open(listed(main), { branch: "contributor/main" }, repo)).toEqual(["as it is"])
    expect(await open(listed(topic), { branch: "topic", tracking: `${fork}:topic` }, repo)).toEqual(["as it is"])
    expect(await open(listed(own), { branch: "topic", upstream: "origin/topic" }, repo)).toEqual(["as it is"])
  })

  test("a clone whose URL is spelled in other letter case is still the PR's", async () => {
    expect(await open(listed(own), { branch: "main" }, "Example/DEMO")).toEqual(["Review PR"])
  })
})

test("2.5 reads the folders' remotes again after a failure, and once they're a minute old", async () => {
  let calls = 0
  let answer = async (): Promise<unknown> => {
    throw new Error("offline")
  }
  const { loadRemoteFolders, originOf, remoteFolders } = createRemoteFolders({
    gitDirectories: () => ["/work"],
    gitRpc: () => ({ githubFolderRepos: () => (calls++, answer()) }) as never,
  })
  try {
    setSystemTime(1_000_000)
    await loadRemoteFolders()
    expect(remoteFolders()).toEqual({})
    await loadRemoteFolders()
    expect(calls).toBe(1)
    answer = async () => ({ repos: { "/work": fork }, remotes: { "/work": [fork] } })
    setSystemTime(1_006_000)
    await loadRemoteFolders()
    expect(remoteFolders()).toEqual({ [fork]: ["/work"] })
    expect(originOf("/work")).toBe(fork)
    answer = async () => ({ repos: { "/work": fork }, remotes: { "/work": [fork, repo] } })
    await loadRemoteFolders()
    expect(calls).toBe(2)
    setSystemTime(1_067_000)
    await loadRemoteFolders()
    expect(remoteFolders()?.[repo]).toEqual(["/work"])
  } finally {
    setSystemTime()
  }
})

test("2.6 notices a remote added while the window is open, and retries a failed read", async () => {
  let now = 0
  let changes = 0
  let answer = async (): Promise<unknown> => {
    throw new Error("offline")
  }
  const checkoutOf = folderChecks(
    { services: { System: { Now: () => now } } },
    (method: string) => (method === "githubFolderRepos" ? answer() : new Promise(() => {})),
    () => changes++,
  )
  const look = async () => {
    checkoutOf("/work", { branch: "topic" }, own)
    await Bun.sleep(0)
    return checkoutOf("/work", { branch: "topic" }, own)
  }
  expect(checkoutOf("/work", {}, own).otherRepo).toBe(true)
  expect(await look()).toMatchObject({ otherRepo: false, origin: null })
  answer = async () => ({ repos: { "/work": fork }, remotes: { "/work": [fork] } })
  now = 61_000
  expect(await look()).toMatchObject({ otherRepo: true, origin: fork })
  answer = async () => ({ repos: { "/work": fork }, remotes: { "/work": [fork, repo] } })
  expect((await look()).otherRepo).toBe(true)
  now = 122_000
  expect((await look()).otherRepo).toBe(false)
  now = 183_000
  await look()
  expect(changes).toBe(3)
})

describe("the 2.5 Review PR picker", () => {
  const holderOf = async (git: Git, reply: () => Promise<unknown>) => {
    require("../support/plain-jsx")
    const { createReviewFlow } = await import("../../src/gui/review/review-flow")
    const directories = ["/work", "/side"]
    const flow = createReviewFlow({
      ctx: { t: (key: string) => key, plural: (key: string) => key },
      currentDialog: () => undefined,
      endReviewStep: () => {},
      gitRpc: () => ({ githubFolderRepos: reply }),
      gitStates: () => ({ "/work": { branch: "main", changes: 0 }, "/side": { changes: 0, ...git } }),
      openDialog: () => {},
      projects: () => [{ id: "p", canonical: "/work", directories }],
      server: () => undefined,
      sessions: () => [],
      setAliasFolder: () => {},
      setMoveStep: () => {},
      stores: { reviewFolders: { value: { list: [] } } },
      ui: {},
    } as unknown as Parameters<typeof createReviewFlow>[0])
    const { localBranch: _, ...item } = topic
    void flow.reviewPr("/work", item as never)
    await Bun.sleep(5)
    return flow.reviewStep()?.candidates.find((candidate) => candidate.onBranch)?.directory
  }
  const origins = (origin: string) => async () => ({ repos: { "/work": origin, "/side": origin }, remotes: {} })

  test("finds the worktree with a fork's branch by the folder's origin", async () => {
    expect(await holderOf({ branch: "topic", upstream: "fork/topic" }, origins(repo))).toBe("/side")
    expect(await holderOf({ branch: "topic", upstream: "origin/topic" }, origins(fork))).toBe("/side")
    expect(await holderOf({ branch: "topic", upstream: "origin/topic" }, origins(repo))).toBeUndefined()
  })

  test("still asks where to review when the origins can't be read", async () => {
    const offline = async () => {
      throw new Error("offline")
    }
    expect(await holderOf({ branch: "contributor/topic" }, offline)).toBe("/side")
  })
})
