import { beforeEach, expect, test } from "bun:test"
import type { Context } from "@opencode/plugin/gui"
import { markShownDiff } from "../../src/changes-panel/view/viewed"
import { UNCONFIRMED_POST } from "../../src/github/unconfirmed"
import type { PrPanelDeps } from "../../src/pr-panel/deps"
import { markDiff, readRevision, reviewState } from "../../src/pr-panel/revisions"
import type { Details } from "../../src/pr-panel/types"
import { createFailure } from "../../src/pr-panel/view/failure"
import { createReview, type ReviewDeps } from "../../src/pr-panel/view/review"

const base = "b".repeat(40)
let count = 0
/** A PR no other test has looked at, first read at `one` and since moved to `two`. */
function moved() {
  const number = ++count
  const [one, two] = ["1", "2"].map((digit) => (digit + number).padEnd(40, "0"))
  const pr = { repo: "example/demo", number, id: `PR_${number}`, headSha: one, baseSha: base, state: "OPEN" }
  readRevision(pr)
  return { ...pr, headSha: two } as unknown as Details
}

type Toast = { title: string; description?: string; actions?: { label: string; run: () => void }[] }
let toasts: Toast[] = []
beforeEach(() => void (toasts = []))
const ctx = {
  t: (key: string, vars?: Record<string, string>) => [key, ...Object.values(vars ?? {})].join(" "),
  toast: { show: (toast: Toast) => void toasts.push(toast) },
  sessions: { current: () => ({ id: "one" }) },
  dialogs: { confirm: async () => true },
} as unknown as Context

/** What Git changes notes for the PR while its full diff is on screen, or with `change`. */
const draw = (pr: Details, change: Partial<Parameters<typeof markShownDiff>[0]> = {}) =>
  markShownDiff({
    commits: () => ({ from: base, head: pr.headSha, baseSha: base, commits: [] }) as never,
    commitView: () => "all",
    preview: () => pr as never,
    pullRequest: () => pr as never,
    remote: () => false,
    remoteFiles: { loaded: false, files: [], truncated: false },
    visible: () => true,
    ...change,
  })

test("the full diff counts as looked at once it's listed on screen, and one commit doesn't", () => {
  const pr = moved()
  draw(pr, { commitView: () => pr.headSha })
  draw(pr, { visible: () => false })
  draw(pr, { diffLoaded: () => false })
  expect(reviewState(pr)).toBe("unseen")
  draw(pr)
  expect(reviewState(pr)).toBe("reviewed")
})

test("a diff that couldn't be loaded is told apart from one that is loading or was never opened", () => {
  const pr = moved()
  draw(pr, { diffLoaded: () => false, diffError: () => "Too large" })
  expect(reviewState(pr)).toBe("failed")
  draw(pr, { diffLoaded: () => false })
  expect(reviewState(pr)).toBe("unseen")
  draw(pr, { preview: () => undefined, diffLoaded: () => false, diffError: () => "Too large" })
  expect(reviewState(pr)).toBe("unseen")
  const remote = { remote: () => true, commits: () => undefined }
  draw(pr, { ...remote, diffError: () => "Too large" })
  expect(reviewState(pr)).toBe("failed")
  draw(pr, { ...remote, remoteFiles: { loaded: true, files: [], headSha: pr.headSha, truncated: false } })
  expect(reviewState(pr)).toBe("reviewed")
})

test("reading the PR and its diff counts under any name of its repository", () => {
  const pr = moved()
  markDiff({ number: pr.number, headSha: pr.headSha }, "shown")
  expect(reviewState({ ...pr, repo: "example/before" })).toBe("reviewed")
  const opened = moved()
  const first = "1" + opened.headSha.slice(1)
  expect(reviewState({ ...opened, repo: "example/before", headSha: first })).toBe("reviewed")
  const other = { ...moved(), headSha: "9".repeat(40) }
  expect(reviewState({ ...other, repo: "example/before" })).toBe("unseen")
})

const review = (rpc: object, change: Partial<ReviewDeps> = {}) => {
  const deps = { rpc: () => rpc, snapshot: () => undefined } as unknown as PrPanelDeps
  return createReview({
    approving: () => false,
    convoBody: () => "My comment",
    ctx,
    deps,
    failure: createFailure({ ctx, deps, props: { sessionID: "one", directory: "/one" } }),
    load: async () => {},
    polishingConvo: () => false,
    postingConvo: () => false,
    prName: () => "the PR",
    setApproving: () => {},
    setComposingConvo: () => {},
    setConvoBody: () => {},
    setPostingConvo: () => {},
    ...change,
  })
}

test("commits whose diff couldn't be loaded can be approved after saying so, and unopened ones can't", async () => {
  const sent: string[] = []
  const { approve } = review({
    githubApprovePullRequest: async ({ sha }: { sha: string }) => {
      sent.push(sha)
      return { ok: true, output: "" }
    },
  })
  const pr = moved()
  await approve(pr)
  expect(toasts.at(-1)?.actions?.map((action) => action.label)).toEqual(["pr.reviewChanges"])
  markDiff(pr, "failed")
  await approve(pr)
  expect(sent).toEqual([])
  expect(toasts.at(-1)?.description).toBe(`pr.unreadable ${pr.headSha.slice(0, 7)}`)
  toasts
    .at(-1)
    ?.actions?.find((action) => action.label === "pr.reviewAnyway")
    ?.run()
  await Bun.sleep(0)
  expect(sent).toEqual([pr.headSha])
})

test("a comment GitHub may have posted keeps its text, isn't called failed and reads the PR again", async () => {
  const replies = [
    async () => ({ ok: false, output: UNCONFIRMED_POST }),
    async () => {
      throw new Error("Connection closed")
    },
  ]
  for (const reply of replies) {
    let loads = 0
    const cleared: unknown[] = []
    const { submitPrComment } = review(
      { githubCommentPullRequest: reply },
      { load: async () => void loads++, setConvoBody: (text: unknown) => cleared.push(text) as never },
    )
    await submitPrComment(moved())
    expect(toasts.at(-1)?.title).toBe("pr.unconfirmed")
    expect(toasts.at(-1)?.actions).toBeUndefined()
    expect(loads).toBe(1)
    expect(cleared).toEqual([])
  }
})
