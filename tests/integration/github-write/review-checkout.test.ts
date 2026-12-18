import { describe, expect, test } from "bun:test"
import { realpathSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fakeGh, ghCalls, type GhRule } from "../../support/fake-gh"
import { createRemotePair, createRepo, tempDir, type Repo } from "../../support/git-fixture"
import type { ReviewCheckout } from "../../support/seams"
import { call, usePlugin } from "./helpers"

const host = usePlugin()

/**
 * Points `repo`'s origin at `git@github.com:acme/web.git`. Git reaches that origin through an SSH command that serves
 * the local bare repository `serve`, or fails when there's none, so nothing leaves this machine.
 */
function onGitHub(repo: Repo, serve?: string) {
  const ssh = join(tempDir("ssh"), "ssh.sh")
  writeFileSync(ssh, serve ? `#!/bin/sh\nexec git upload-pack '${serve}'\n` : "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  repo.git("config", "core.sshCommand", ssh)
  repo.git("config", "ssh.variant", "simple")
  repo.git("config", "remote.origin.url", "git@github.com:acme/web.git")
  return repo
}
const githubRepo = () => onGitHub(createRepo())

const prLookup = (pr: Record<string, unknown> | null = {}): GhRule => ({
  args: ["graphql", "number=7"],
  json: {
    data: {
      repository: {
        pullRequest: pr && {
          id: "PR_7",
          number: 7,
          title: "Add login",
          url: "https://github.com/acme/web/pull/7",
          isDraft: false,
          state: "OPEN",
          updatedAt: "2026-01-02T03:04:05Z",
          headRefName: "feature/login",
          baseRefName: "main",
          isCrossRepository: false,
          author: { login: "octo" },
          repository: { nameWithOwner: "acme/web" },
          headRepositoryOwner: { login: "acme" },
          ...pr,
        },
      },
    },
  },
})
const checkoutRule = (reply: Omit<GhRule, "args"> = { stdout: "Switched to a new branch 'feature/login'\n" }) => ({
  args: ["pr", "checkout"],
  ...reply,
})

const review = (directory: string, input: { repo?: string; runID?: string } = {}) =>
  call<ReviewCheckout>(host, "githubReviewCheckout", {
    directory,
    runID: "run-1",
    repo: "acme/web",
    number: 7,
    ...input,
  })

const streamed = (runID = "run-1") =>
  host.events
    .filter((event) => event.event === "output")
    .map((event) => event.data as { runID: string; text: string })
    .filter((data) => data.runID === runID)
    .map((data) => data.text)
    .join("")

describe("checking a pull request out for review", () => {
  test("checks the PR out with gh, streams its output, and fetches the base", async () => {
    const { remote, upstream, local } = createRemotePair()
    onGitHub(local, remote)
    const base = upstream.commit("Base moved", { "base.txt": "new\n" })
    upstream.git("push", "-q", "origin", "main")
    fakeGh([prLookup(), checkoutRule()])

    expect(await review(local.dir)).toEqual({
      ok: true,
      output: "Switched to a new branch 'feature/login'\n",
      branch: "feature/login",
      base: "main",
    })
    const calls = ghCalls()
    expect(calls).toHaveLength(2)
    expect(calls[0].args).toContain("owner=acme")
    expect(calls[0].args).toContain("name=web")
    expect(calls[1].args).toEqual(["pr", "checkout", "7", "--repo", "acme/web", "--branch", "feature/login"])
    expect(realpathSync(calls[1].cwd)).toBe(realpathSync(local.dir))
    expect(streamed()).toBe("Switched to a new branch 'feature/login'\n")
    expect(local.git("rev-parse", "origin/main")).toBe(base)
  })

  test("streams both of gh's output streams under the run's id", async () => {
    const local = githubRepo()
    fakeGh([prLookup(), checkoutRule({ stdout: "Switched\n", stderr: "remote: Enumerating objects\n" })])
    const result = await review(local.dir, { runID: "run-2" })
    expect(result.ok).toBe(true)
    expect(result.output.split("\n").sort()).toEqual(["", "Switched", "remote: Enumerating objects"])
    expect(streamed("run-2")).toContain("Switched\n")
    expect(streamed("run-2")).toContain("remote: Enumerating objects\n")
    expect(streamed("run-1")).toBe("")
  })

  test("checks a fork's branch out under its owner's name", async () => {
    const local = githubRepo()
    fakeGh([prLookup({ isCrossRepository: true, headRepositoryOwner: { login: "bob" } }), checkoutRule()])
    expect((await review(local.dir)).branch).toBe("bob/feature/login")
    expect(ghCalls()[1].args).toEqual(["pr", "checkout", "7", "--repo", "acme/web", "--branch", "bob/feature/login"])
  })

  test("names a fork's branch after the author when the head repository is gone", async () => {
    const local = githubRepo()
    fakeGh([prLookup({ isCrossRepository: true, headRepositoryOwner: null }), checkoutRule()])
    expect((await review(local.dir)).branch).toBe("octo/feature/login")
  })

  test("still succeeds when the base can't be fetched", async () => {
    const local = githubRepo()
    fakeGh([prLookup(), checkoutRule()])
    expect(await review(local.dir)).toMatchObject({ ok: true, branch: "feature/login", base: "main" })
    expect(local.git("for-each-ref", "refs/remotes")).toBe("")
    // The failed fetch's error follows gh's output in the same run.
    expect(streamed()).toStartWith("Switched to a new branch 'feature/login'\n")
    expect(streamed()).toContain("fatal: Could not read from remote repository.")
  })

  test("continues when the PR's branch is already checked out in this folder", async () => {
    const local = githubRepo()
    local.git("checkout", "-q", "-b", "feature/login")
    fakeGh([prLookup(), checkoutRule({ stdout: "Already on 'feature/login'\n" })])
    expect(await review(local.dir)).toMatchObject({ ok: true, branch: "feature/login" })
  })

  test("refuses a branch that's checked out in another worktree", async () => {
    const local = githubRepo()
    const other = join(tempDir("worktree"), "login")
    local.git("worktree", "add", "-q", "-b", "feature/login", other)
    fakeGh([prLookup(), checkoutRule()])
    const result = await review(local.dir)
    expect({ ...result, worktree: realpathSync(result.worktree!) }).toEqual({
      ok: false,
      reason: "worktree",
      output: "",
      branch: "feature/login",
      worktree: realpathSync(other),
    })
    expect(ghCalls()).toHaveLength(1)
  })

  test("ignores another worktree's branch that only shares the PR branch's prefix", async () => {
    const local = githubRepo()
    local.git("worktree", "add", "-q", "-b", "feature/login/v2", join(tempDir("worktree"), "v2"))
    fakeGh([prLookup({ headRefName: "feature" }), checkoutRule()])
    expect(await review(local.dir)).toMatchObject({ ok: true, branch: "feature" })
  })

  test("reports a failed checkout with what gh printed", async () => {
    const local = githubRepo()
    fakeGh([prLookup(), checkoutRule({ code: 1, stderr: "fatal: couldn't find remote ref refs/pull/7/head\n" })])
    expect(await review(local.dir)).toEqual({
      ok: false,
      reason: "error",
      output: "fatal: couldn't find remote ref refs/pull/7/head\n",
      branch: "feature/login",
    })
    expect(streamed()).toBe("fatal: couldn't find remote ref refs/pull/7/head\n")
  })

  test("refuses a folder with uncommitted changes before asking GitHub", async () => {
    const local = githubRepo()
    local.write("notes.txt", "draft\n")
    fakeGh([prLookup(), checkoutRule()])
    expect(await review(local.dir)).toEqual({ ok: false, reason: "dirty", output: "?? notes.txt" })
    expect(ghCalls()).toEqual([])
  })

  test("refuses a PR from another repo than the folder's origin", async () => {
    const local = githubRepo()
    fakeGh([prLookup(), checkoutRule()])
    expect(await review(local.dir, { repo: "acme/api" })).toEqual({ ok: false, reason: "mismatch", output: "acme/web" })
    expect(ghCalls()).toEqual([])
  })

  test("a previous checkout cannot authorize the same folder after its origin changes", async () => {
    const local = githubRepo()
    fakeGh([prLookup(), checkoutRule()])
    expect((await review(local.dir)).ok).toBe(true)
    local.git("remote", "set-url", "origin", "git@github.com:example/other.git")
    expect(await review(local.dir)).toMatchObject({ ok: false, reason: "mismatch", output: "example/other" })
    expect(ghCalls()).toHaveLength(2)
  })

  test("matches the repo name regardless of case", async () => {
    const local = githubRepo()
    fakeGh([prLookup(), checkoutRule()])
    expect((await review(local.dir, { repo: "Acme/Web" })).ok).toBe(true)
  })

  test("refuses a folder whose origin isn't on GitHub", async () => {
    const repo = createRepo()
    fakeGh([])
    expect(await review(repo.dir)).toEqual({ ok: false, reason: "mismatch", output: "" })
  })

  test("reports a PR that doesn't exist", async () => {
    const local = githubRepo()
    fakeGh([prLookup(null), checkoutRule()])
    expect(await review(local.dir)).toEqual({
      ok: false,
      reason: "error",
      output: "Pull request #7 not found in acme/web",
    })
    expect(ghCalls()).toHaveLength(1)
  })

  test("reports a failed lookup with gh's message, or which pull request couldn't be looked up", async () => {
    const local = githubRepo()
    fakeGh([{ args: ["graphql"], code: 1, stderr: "HTTP 401: Bad credentials" }])
    expect(await review(local.dir)).toEqual({ ok: false, reason: "error", output: "HTTP 401: Bad credentials" })
    fakeGh([{ args: ["graphql"], code: 1 }])
    expect(await review(local.dir)).toEqual({
      ok: false,
      reason: "error",
      output: "Couldn't look up pull request #7 in acme/web.",
    })
  })

  test("refuses a relative folder", async () => {
    fakeGh([])
    expect(await review("acme/web")).toEqual({ ok: false, reason: "error", output: "Not an absolute path." })
  })

  test("refuses a second checkout in the same folder while one is running", async () => {
    const local = githubRepo()
    fakeGh([prLookup(), checkoutRule()])
    const first = review(local.dir)
    expect(await review(local.dir)).toEqual({
      ok: false,
      reason: "error",
      output: "Another git action is still running here.",
    })
    expect((await first).ok).toBe(true)
    expect((await review(local.dir)).ok).toBe(true)
  })
})
