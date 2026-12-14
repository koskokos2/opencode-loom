import { expect, test } from "bun:test"
import { commitHookFailed, failureHeadline, failureReportText, plainGitOutput } from "../../support/seams"

test("sums up long failure output in one line, preferring git's own reason", () => {
  const lint = Array.from({ length: 300 }, (_, i) => `src/file${i}.ts: warning`).join("\n")
  expect(failureHeadline(`${lint}\n\x1b[31merror: script returned 1\x1b[0m\nhusky - done`)).toBe("Script returned 1")
  expect(failureHeadline(`${lint}\n\nFound 300 problems\n`)).toBe("Found 300 problems")
  expect(failureHeadline("Counting objects\r50%\rremote: rejected")).toBe("remote: rejected")
  expect(failureHeadline("x".repeat(500), 20)).toBe(`${"x".repeat(19)}…`)
  expect(failureHeadline("  \n")).toBe("")
})

test("recognizes explicitly reported commit hook failures, including colored output", () => {
  expect(commitHookFailed("error: pre-commit hook failed")).toBe(true)
  expect(commitHookFailed("husky - commit-msg script failed (code 1)")).toBe(true)
  expect(commitHookFailed("Check YAML........\x1b[31mFailed\x1b[0m\r\n- hook id: check-yaml")).toBe(true)
})

test("recognizes a hook script that crashes before reporting a failure", () => {
  expect(commitHookFailed(".husky/pre-commit: line 2: .husky/_/husky.sh: No such file or directory")).toBe(true)
  expect(commitHookFailed(".git/hooks/commit-msg: 3: lint: not found")).toBe(true)
  expect(commitHookFailed("hint: The '.husky/pre-commit' hook was ignored because it's not set as executable.")).toBe(
    false,
  )
})

test("does not mistake general commit errors or a passing hook for a hook failure", () => {
  expect(commitHookFailed("nothing to commit, working tree clean")).toBe(false)
  expect(commitHookFailed("Check YAML........Passed\n- hook id: check-yaml\nerror: gpg failed to sign the data")).toBe(
    false,
  )
})

test("removes terminal formatting from recovery text while keeping the output", () => {
  expect(plainGitOutput("\x1b[31mCommit rejected\x1b[0m\n\x1b[KCheck the subject")).toBe(
    "Commit rejected\nCheck the subject",
  )
})

test("a failure report tells the agent what was asked, where, and the state before", () => {
  const text = failureReportText({
    action: "push feature-x",
    source: "Loom's Push",
    directory: "/work/app-feature",
    at: Date.UTC(2026, 0, 2, 3, 4, 5),
    state: {
      branch: "feature-x",
      head: "abc123",
      upstream: "origin/feature-x",
      ahead: 2,
      behind: 1,
      changes: 3,
      unstaged: 1,
    },
    pr: { repo: "acme/app", number: 12, title: "Add search", branch: "feature-x", base: "main", headSha: "def456" },
    details: [
      { label: "Commit message", text: "Add search\n\nWith filters" },
      { label: "Empty", text: " " },
    ],
    command: "git push",
    output: "\x1b[31m! [rejected] feature-x -> feature-x (fetch first)\x1b[0m\n",
  })
  expect(text).toBe(
    [
      "Action: push feature-x",
      "Started from: Loom's Push",
      "When: 2026-01-02T03:04:05.000Z",
      "Folder: /work/app-feature",
      "",
      "Git state just before, as Loom last read it:",
      "- Branch feature-x at abc123",
      "- Upstream origin/feature-x (2 ahead, 1 behind)",
      "- Uncommitted changes: 3 files, 1 with unstaged changes",
      "",
      'Pull request: acme/app#12 "Add search"',
      "- feature-x → main",
      "- Latest commit on GitHub: def456",
      "",
      "Commit message:\nAdd search\n\nWith filters",
      "",
      "Command: git push",
      "",
      "Output:",
      "! [rejected] feature-x -> feature-x (fetch first)",
    ].join("\n"),
  )
})

test("a failure report notes a detached HEAD, a missing upstream and empty output", () => {
  const detached = failureReportText({
    action: "stage a.ts",
    source: "Loom's Git changes panel: Stage",
    directory: "/work/app",
    at: 0,
    state: { head: "abc123", changes: 0 },
    output: "",
  })
  expect(detached).toContain("- Detached HEAD at abc123\n- Uncommitted changes: none")
  expect(detached).toEndWith("Output:\n(none)")
  expect(
    failureReportText({ action: "x", source: "y", directory: "/d", at: 0, state: { branch: "main" }, output: "" }),
  ).toContain("- Branch main\n- No upstream")
})
