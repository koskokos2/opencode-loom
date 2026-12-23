import { expect, test } from "bun:test"
import { withSnooze } from "../../../src/gui/dialog/snooze-rules"
import { checksWait, noticeVersion } from "../../../src/pr-queue"
import type { BranchPullRequest } from "../../../src/rpc/github-types"

const pr = { repo: "example/demo", number: 1, state: "open", headSha: "a", mergeState: "CLEAN" } as BranchPullRequest
const item = (changes: Partial<BranchPullRequest> = {}) => ({
  key: "pr:example/demo#1",
  version: noticeVersion({ ...pr, ...changes }, 500, false),
})
const others = [{ key: "git:/work", version: "a:1", until: 0 }]
const choose = (until: number, live?: ReturnType<typeof item>) =>
  withSnooze([...others, { ...item(), until: 0 }], item(), live, until, 1000, checksWait())

test("a snooze chosen from an open menu replaces the item's earlier one", () => {
  for (const until of [0, -1, 2000])
    for (const live of [item(), item({ mergeState: "BEHIND" }), undefined])
      expect(choose(until, live)).toEqual([...others, { ...item(), until }])
})

test("an update that arrived behind the menu ends Until the next update, but not Until tomorrow", () => {
  const pushed = item({ headSha: "b" })
  expect(choose(0, pushed)).toBeUndefined()
  expect(choose(2000, pushed)).toHaveLength(2)
})
