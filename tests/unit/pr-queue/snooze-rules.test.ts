import { expect, test } from "bun:test"
import type { BranchPullRequest } from "../../../src/rpc/github-types"
import {
  CHECKS_START_MS,
  type ChecksState,
  checksState,
  checksWait,
  continueSnooze,
  noticeVersion,
} from "../../support/seams"

const listed: BranchPullRequest = {
  repo: "example/demo",
  branch: "retry",
  base: "main",
  number: 17,
  title: "Retry uploads",
  url: "https://github.com/example/demo/pull/17",
  state: "open",
  review: "",
  checks: "",
}
const local = { ...listed, headSha: "a", review: "APPROVED", checks: "SUCCESS", mergeState: "CLEAN", waiting: 0 }

/** What a saved and a current value mean together: the snooze keeps the saved one, takes in the current one, or ends. */
type Outcome = "keeps" | "takes" | "ends"
type Row<T> = [saved: T, now: T, outcome: Outcome]

function check<T>(rows: Row<T>[], version: (value: T) => string) {
  for (const [saved, now, outcome] of rows) {
    const expected = { keeps: version(saved), takes: version(now), ends: undefined }[outcome]
    expect([saved, now, continueSnooze(version(saved), version(now))]).toEqual([saved, now, expected])
  }
}

test("until the next update: other people's comments", () => {
  const NOT_LOADED = -1
  const NONE = 0
  check<number>(
    [
      [NOT_LOADED, NOT_LOADED, "keeps"],
      [NOT_LOADED, NONE, "takes"],
      [NOT_LOADED, 400, "takes"],
      [NONE, NOT_LOADED, "keeps"],
      [NONE, NONE, "keeps"],
      [NONE, 400, "ends"],
      [400, NOT_LOADED, "keeps"],
      [400, NONE, "keeps"],
      [400, 300, "keeps"],
      [400, 400, "keeps"],
      [400, 500, "ends"],
    ],
    (at) => {
      const parts: unknown[] = JSON.parse(noticeVersion(local, 500, false))
      // Only a PR known from the lists alone has no comments loaded, and then no commit either.
      if (at === NOT_LOADED) parts[0] = parts[5] = null
      else parts[5] = at
      // The commit comes and goes with the comments; keep it out of the comparison.
      parts[0] = null
      return JSON.stringify(parts)
    },
  )
})

test("until the next update: the PR's own update time", () => {
  check<number>(
    [
      [0, 0, "keeps"],
      [0, 500, "takes"],
      [500, 0, "keeps"],
      [500, 400, "keeps"],
      [500, 500, "keeps"],
      [500, 600, "ends"],
    ],
    (updated) => noticeVersion(local, updated, false),
  )
})

test("until the next update: checks, reviews and the commit have no order, so any other value ends it", () => {
  const values = [
    [undefined, undefined, "keeps"],
    [undefined, "", "takes"],
    [undefined, "FAILURE", "takes"],
    ["", undefined, "keeps"],
    ["", "", "keeps"],
    ["", "FAILURE", "ends"],
    ["FAILURE", undefined, "keeps"],
    ["FAILURE", "", "ends"],
    ["FAILURE", "FAILURE", "keeps"],
    ["FAILURE", "SUCCESS", "ends"],
  ] satisfies Row<string | undefined>[]
  for (const part of ["checks", "review"] as const)
    check<string | undefined>(values, (value) =>
      noticeVersion({ ...listed, [part]: value }, 500, false, value !== undefined),
    )
  check<string>(
    [
      ["", "a", "takes"],
      ["a", "", "keeps"],
      ["a", "a", "keeps"],
      ["a", "b", "ends"],
    ],
    (sha) => JSON.stringify([sha || null, "SUCCESS", "APPROVED", 0, "CLEAN", 0, 500, false]),
  )
})

test("until the next update: whether your review is requested", () => {
  check<boolean | undefined>(
    [
      [undefined, undefined, "keeps"],
      [undefined, false, "takes"],
      [undefined, true, "takes"],
      [false, undefined, "keeps"],
      [false, false, "keeps"],
      [false, true, "ends"],
      [true, undefined, "keeps"],
      [true, false, "ends"],
      [true, true, "keeps"],
    ],
    (requested) => noticeVersion(local, 500, requested),
  )
})

test("until the next update: a merge into the base branch isn't an update, but the conflict it causes is", () => {
  check<string>(
    [
      ["CLEAN", "BEHIND", "keeps"],
      ["UNSTABLE", "BEHIND", "keeps"],
      ["BLOCKED", "BEHIND", "keeps"],
      ["BEHIND", "BEHIND", "keeps"],
      ["", "BEHIND", "takes"],
      ["CLEAN", "UNKNOWN", "keeps"],
      ["CLEAN", "DIRTY", "ends"],
      ["BEHIND", "DIRTY", "ends"],
      ["CLEAN", "BLOCKED", "ends"],
    ],
    (mergeState) => noticeVersion({ ...local, mergeState }, 500, false),
  )
  const behind = continueSnooze(
    noticeVersion(local, 500, false),
    noticeVersion({ ...local, mergeState: "BEHIND" }, 500, false),
  )
  expect(continueSnooze(behind ?? "", noticeVersion({ ...local, mergeState: "DIRTY" }, 500, false))).toBeUndefined()
})

test("lists read before the snooze change nothing, while the sidebar's own copy still can", () => {
  const saved = noticeVersion(local, 700, true)
  const older = { ...listed, checks: "PENDING", review: "REVIEW_REQUIRED" }
  expect(continueSnooze(saved, noticeVersion(older, 500, false))).toBe(saved)
  expect(continueSnooze(saved, noticeVersion(older, 700, true))).toBeUndefined()
  expect(continueSnooze(saved, noticeVersion(local, 500, false))).toBe(saved)
  expect(continueSnooze(saved, noticeVersion({ ...local, headSha: "b" }, 500, false))).toBeUndefined()
  expect(continueSnooze(saved, noticeVersion({ ...local, othersCommentedAt: 900 }, 500, true))).toBeUndefined()
})

test("snoozes saved before no comments was a value of its own keep working", () => {
  const commented = noticeVersion({ ...local, othersCommentedAt: 900 }, 500, false)
  for (const none of [null, undefined, ""]) {
    const old = JSON.stringify(["a", "SUCCESS", "APPROVED", 0, "CLEAN", none, 500, false])
    expect(continueSnooze(old, noticeVersion(local, 500, false))).toBe(noticeVersion(local, 500, false))
    expect(continueSnooze(old, commented)).toBeUndefined()
  }
  // One from the lists alone never knew about comments.
  const list = JSON.stringify([null, "SUCCESS", "APPROVED", null, "CLEAN", null, 500, false])
  expect(continueSnooze(list, commented)).toBe(commented)
})

test("until checks finish", () => {
  const start = 1_000
  const soon = start + CHECKS_START_MS - 1
  const later = start + CHECKS_START_MS
  const over = (saved: string, now: string, ...reads: [ChecksState | undefined, number][]) => {
    const wait = checksWait()
    return reads.map(([checks, time]) => wait.over("pr", saved, now, checks, time)).at(-1)
  }
  const saved = noticeVersion({ ...local, checks: "PENDING" }, 500, false)
  const rows: [now: string, reads: [ChecksState | undefined, number][], ends: boolean][] = [
    [
      "not loaded",
      [
        [undefined, start],
        [undefined, later],
      ],
      false,
    ],
    [
      "running",
      [
        ["running", start],
        ["running", later],
      ],
      false,
    ],
    ["finished", [["finished", start]], true],
    [
      "none yet",
      [
        ["none", start],
        ["none", soon],
      ],
      false,
    ],
    [
      "none started",
      [
        ["none", start],
        ["none", later],
      ],
      true,
    ],
    [
      "none, then not loaded",
      [
        ["none", start],
        [undefined, later],
      ],
      false,
    ],
    [
      "none, then running, then none",
      [
        ["none", start],
        ["running", soon],
        ["none", later],
      ],
      false,
    ],
  ]
  // A snooze from an earlier version, or one whose saved text says nothing, follows the same rows.
  for (const version of [saved, "[]", "before"])
    for (const [name, reads, ends] of rows)
      expect([name, over(version, noticeVersion(local, 500, false), ...reads)]).toEqual([name, ends])
  // Lists read before the snooze can show the checks of an earlier commit.
  const list = (updated: number) => noticeVersion({ ...listed, checks: "SUCCESS" }, updated, false)
  expect(over(saved, list(400), ["finished", start])).toBe(false)
  expect(over(saved, list(500), ["finished", start])).toBe(true)
  expect(over(saved, list(600), ["finished", start])).toBe(true)
})

test("having no checks is known once the PR's details have loaded", () => {
  const states = [
    [listed, undefined],
    [{ ...listed, headSha: "a" }, "none"],
    [{ ...listed, review: "APPROVED" }, "none"],
    [{ ...listed, mergeState: "" }, "none"],
    [{ ...listed, checks: "EXPECTED" }, "running"],
    [{ ...listed, checks: "PENDING" }, "running"],
    [{ ...listed, checks: "ERROR" }, "finished"],
  ] as const
  for (const [pr, state] of states) expect([pr, checksState(pr)]).toEqual([pr, state])
  expect(checksState(listed, true)).toBe("none")
})

test("the wait for checks to start says when to look again", () => {
  const wait = checksWait()
  expect(wait.next(0)).toBe(Infinity)
  wait.over("pr", "", "", "none", 1_000)
  expect(wait.next(1_000)).toBe(1_000 + CHECKS_START_MS)
  expect(wait.next(1_000 + CHECKS_START_MS)).toBe(Infinity)
})
