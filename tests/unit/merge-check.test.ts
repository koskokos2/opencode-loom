import type { Context } from "@opencode/plugin/gui"
import { expect, test } from "bun:test"
import type { LoomClient } from "../../src/gui/plugin-context"
import { merges } from "../../src/gui/prs/merge-tracking"
import { MERGE_CHANGED, mergeProblem } from "../../src/pr-panel/view/merge-check"

type Shown = Parameters<typeof mergeProblem>[1]
const shown = {
  repo: "example/demo",
  number: 17,
  id: "PR_17",
  viewer: "reviewer",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  branch: "topic",
  base: "main",
  state: "OPEN",
} as Shown

test("a merge is stopped once the PR has another base, is closed, or gh uses another account", async () => {
  const problem = (pr?: Partial<Shown>) =>
    mergeProblem({ githubPullRequestSummary: async () => ({ pr }) } as unknown as LoomClient, shown)
  expect(await problem({ ...shown, baseSha: "new" })).toBeUndefined()
  for (const change of [{ base: "release" }, { state: "CLOSED" }, { viewer: "other" }, { headSha: "new" }])
    expect(await problem({ ...shown, ...change })).toBe(MERGE_CHANGED)
  expect(await problem()).toBe("Could not verify the pull request.")
})

test("a queued or auto merge that carries on after a push ends as merged, not failed", () => {
  const titles: string[] = []
  const tracker = merges({
    t: (key: string) => key,
    toast: { show: ({ title }: { title: string }) => titles.push(title) },
  } as unknown as Context)
  const pushed = { ...shown, headSha: "c".repeat(40) }
  tracker.record(shown, "auto")
  tracker.observe({ ...pushed, merge: { pending: "auto" } } as Shown)
  expect(tracker.find(shown)?.state).toBe("auto")
  tracker.observe({ ...pushed, state: "MERGED" })
  expect(tracker.find(shown)?.state).toBe("merged")
  expect(titles).toEqual(["pr.mergedToast"])
  tracker.record(shown, "queued")
  tracker.observe(pushed)
  expect(tracker.find(shown)?.state).toBe("failed")
})
