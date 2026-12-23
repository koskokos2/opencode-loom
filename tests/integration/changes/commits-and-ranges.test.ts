import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { branchCommits, ENV, fetchPullRequest, rangeFiles } from "../../support/seams"
import { createRemotePair, createRepo, tempDir, type Repo } from "../../support/git-fixture"
import { binaryBytes, byPath, fakeLfs, lfsPointer, lines } from "./helpers"

// `main` with a `feature` branch two commits ahead and a merge of `main` in between; returns to `feature`.
const featureBranch = () => {
  const repo = createRepo({ files: { "a.txt": lines(3) } })
  repo.git("switch", "-q", "-c", "feature")
  const first = repo.commit("Add b", { "b.txt": "1\n2\n" })
  repo.git("switch", "-q", "main")
  const mainCommit = repo.commit("Main moves on", { "main.txt": "m\n" })
  repo.git("switch", "-q", "feature")
  repo.git("merge", "-q", "--no-edit", "main")
  const second = repo.commit("Edit a\x1fwith separator", { "a.txt": "line 1\n" })
  return { repo, first, second, mainCommit }
}

describe("files changed between commits", () => {
  test("lists edits, additions, deletions, renames and binary files with their counts", async () => {
    const repo = createRepo({ files: { "edit.txt": lines(3), "gone.txt": "x\n", "move.txt": lines(20) } })
    const from = repo.head()
    repo.git("mv", "move.txt", "moved.txt")
    repo.remove("gone.txt")
    repo.write("edit.txt", "line 1\nline 3\nnew\n").write("data.bin", binaryBytes(30)).write("new.txt", "n\n")
    const to = repo.commit("Everything")
    const { files, total } = await rangeFiles(repo.dir, from, to)
    expect(total).toBe(5)
    const listed = byPath(files)
    expect(listed["edit.txt"]).toEqual({
      path: "edit.txt",
      staged: "M",
      stagedAdded: 1,
      stagedDeleted: 1,
      unstagedAdded: 0,
      unstagedDeleted: 0,
      binary: false,
    })
    expect(listed["gone.txt"]).toMatchObject({ staged: "D", stagedDeleted: 1 })
    expect(listed["moved.txt"]).toMatchObject({ staged: "R", oldPath: "move.txt", stagedAdded: 0 })
    expect(listed["data.bin"]).toMatchObject({ staged: "A", binary: true, stagedAdded: 0 })
    expect(listed["new.txt"]).toMatchObject({ staged: "A", stagedAdded: 1 })
  })

  test("accepts abbreviated commits and a parent suffix", async () => {
    const repo = createRepo()
    const to = repo.commit("Edit", { "README.md": "edited\n" })
    const { files } = await rangeFiles(repo.dir, `${to.slice(0, 8)}^`, to.slice(0, 8))
    expect(files.map((file) => file.path)).toEqual(["README.md"])
  })

  test("Git LFS files read as binary with no counts", async () => {
    const repo = createRepo()
    fakeLfs(repo, "*.psd")
    const from = repo.commit("Track art", { "art.psd": lfsPointer("one").text })
    const to = repo.commit("Change art", { "art.psd": lfsPointer("two").text })
    expect((await rangeFiles(repo.dir, from, to)).files).toEqual([
      expect.objectContaining({ path: "art.psd", binary: true, stagedAdded: 0, stagedDeleted: 0 }),
    ])
  })

  test.each([
    ["HEAD", "abcdef1"],
    ["abcdef1", "main"],
    ["abcdef1", "--output=/tmp/x"],
  ])("refuses %p..%p", async (from, to) => {
    await expect(rangeFiles("/unused", from, to)).rejects.toThrow("Invalid revision")
  })

  test("an unknown commit is an error", async () => {
    const repo = createRepo()
    await expect(rangeFiles(repo.dir, "1234567", repo.head())).rejects.toThrow()
  })
})

describe("commits on a branch", () => {
  test("lists the branch's own commits newest first, leaving out merges", async () => {
    const { repo, first, second } = featureBranch()
    const result = await branchCommits(repo.dir)
    expect(result).toEqual({
      base: "main",
      from: repo.git("merge-base", "main", "feature"),
      head: second,
      commits: [
        { sha: second, subject: "Edit a\x1fwith separator", added: 0, deleted: 2, time: expect.any(Number) },
        { sha: first, subject: "Add b", added: 2, deleted: 0, time: expect.any(Number) },
      ],
      added: 2,
      deleted: 2,
    })
    expect(Math.abs(result.commits[0].time! - Date.now())).toBeLessThan(10 * 60_000)
  })

  test("prefers a named base branch and ignores names that look like options or ranges", async () => {
    const { repo, second } = featureBranch()
    repo.git("branch", "develop", second + "^")
    expect((await branchCommits(repo.dir, undefined, "develop")).commits.map((commit) => commit.sha)).toEqual([second])
    expect((await branchCommits(repo.dir, undefined, "-develop")).base).toBe("main")
    expect((await branchCommits(repo.dir, undefined, "main..develop")).base).toBe("main")
    expect((await branchCommits(repo.dir, undefined, "missing")).base).toBe("main")
  })

  test("falls back to master and then to the remote's default branch", async () => {
    const repo = createRepo()
    repo.git("branch", "-m", "master")
    repo.git("switch", "-q", "-c", "topic")
    repo.commit("Topic")
    expect((await branchCommits(repo.dir)).base).toBe("master")

    const { local } = createRemotePair()
    local.git("switch", "-q", "-c", "topic")
    local.commit("Topic")
    expect((await branchCommits(local.dir)).base).toBe("origin/main")
  })

  test("a repository without any base branch has no commits to list", async () => {
    const repo = createRepo()
    repo.git("branch", "-m", "trunk")
    expect(await branchCommits(repo.dir)).toEqual({ commits: [], added: 0, deleted: 0 })
  })

  test("a branch with no history in common with its base lists nothing", async () => {
    const repo = createRepo()
    repo.git("switch", "-q", "--orphan", "island")
    repo.commit("Island", { "island.txt": "i\n" })
    expect(await branchCommits(repo.dir)).toEqual({ base: "main", commits: [], added: 0, deleted: 0 })
  })

  test("measures from GitHub's base commit when it is present", async () => {
    const { repo, first, second, mainCommit } = featureBranch()
    const result = await branchCommits(repo.dir, undefined, "main", first)
    expect(result.baseSha).toBe(first)
    expect(result.from).toBe(first)
    expect(result.commits.map((commit) => commit.sha)).toEqual([second, mainCommit])
    const missing = await branchCommits(repo.dir, undefined, "main", "0".repeat(40))
    expect(missing.baseSha).toBeUndefined()
    expect(missing.commits).toHaveLength(2)
  })

  test("lists another commit's history without checking it out", async () => {
    const { repo, first } = featureBranch()
    repo.git("switch", "-q", "main")
    const result = await branchCommits(repo.dir, undefined, undefined, undefined, first)
    expect(result.head).toBe(first)
    expect(result.commits.map((commit) => commit.subject)).toEqual(["Add b"])
  })

  test("refuses a head that isn't a full commit id", async () => {
    await expect(branchCommits(createRepo().dir, undefined, undefined, undefined, "HEAD")).rejects.toThrow(
      "Invalid revision",
    )
  })

  test("lists at most a hundred commits", async () => {
    const repo = createRepo()
    const stream = Array.from({ length: 101 }, (_, i) =>
      [
        "commit refs/heads/topic",
        `committer Test <test@example.invalid> ${1_700_000_000 + i} +0000`,
        `data ${`c${i}`.length}`,
        `c${i}`,
        ...(i === 0 ? [`from ${repo.head()}`] : []),
        "",
      ].join("\n"),
    )
    execFileSync("git", ["-C", repo.dir, "fast-import", "--quiet"], { input: stream.join("") })
    repo.git("switch", "-q", "topic")
    const result = await branchCommits(repo.dir)
    expect(result.commits).toHaveLength(100)
    expect(result.commits[0]).toMatchObject({ subject: "c100", time: (1_700_000_000 + 100) * 1000 })
  })

  test("an aborted request finds no base", async () => {
    const repo = createRepo()
    expect(await branchCommits(repo.dir, AbortSignal.abort())).toEqual({ commits: [], added: 0, deleted: 0 })
  })
})

describe("fetching a pull request's head", () => {
  // `upstream` publishes a commit as GitHub would at refs/pull/<number>/head; the local clone hasn't seen it.
  const publishPr = (number = 7) => {
    const pair = createRemotePair()
    pair.upstream.git("switch", "-q", "-c", "pr")
    const head = pair.upstream.commit("PR work", { "pr.txt": "p\n" })
    pair.upstream.git("push", "-q", "origin", `HEAD:refs/pull/${number}/head`)
    return { ...pair, head }
  }
  const hasObject = (repo: Repo, sha: string) => {
    try {
      repo.git("cat-file", "-e", `${sha}^{commit}`)
      return true
    } catch {
      return false
    }
  }

  test("fetches the head without creating a local branch", async () => {
    const { local, head } = publishPr()
    const branches = local.git("branch", "-a")
    expect(hasObject(local, head)).toBe(false)
    expect(await fetchPullRequest(local.dir, { number: 7 })).toEqual({ ok: true, head })
    expect(hasObject(local, head)).toBe(true)
    expect(local.git("branch", "-a")).toBe(branches)
    expect(await fetchPullRequest(local.dir, { number: 7 })).toEqual({ ok: true, head })
  })

  test("also fetches the base branch when GitHub's base commit is missing", async () => {
    const { local, upstream, head } = publishPr()
    upstream.git("switch", "-q", "main")
    const base = upstream.commit("Base moves", { "base.txt": "b\n" })
    upstream.git("push", "-q", "origin", "main")
    expect(await fetchPullRequest(local.dir, { number: 7, base: "main", baseSha: base })).toEqual({ ok: true, head })
    expect(local.git("rev-parse", "origin/main")).toBe(base)
  })

  /** The git commands that contacted the remote while `task` ran. */
  const remoteCommands = async (task: () => Promise<unknown>) => {
    const log = join(tempDir("trace"), "git.log")
    const env: NodeJS.ProcessEnv = ENV
    env.GIT_TRACE = log
    try {
      await task()
    } finally {
      delete env.GIT_TRACE
    }
    return [...readFileSync(log, "utf8").matchAll(/built-in: git (fetch|ls-remote) /g)].map((match) => match[1])
  }

  test("a head GitHub reported is served without the remote once it's local, and with one connection before", async () => {
    const { local, upstream, head } = publishPr()
    upstream.git("switch", "-q", "main")
    const base = upstream.commit("Base moves", { "base.txt": "b\n" })
    upstream.git("push", "-q", "origin", "main")
    const input = { number: 7, headSha: head, base: "main", baseSha: base }
    const open = async () => expect(await fetchPullRequest(local.dir, input)).toEqual({ ok: true, head })
    expect(await remoteCommands(open)).toEqual(["fetch"])
    expect(local.git("rev-parse", "origin/main")).toBe(base)
    expect(await remoteCommands(open)).toEqual([])
  })

  test("a base branch that's gone doesn't keep the head from being fetched", async () => {
    const { local, head } = publishPr()
    const input = { number: 7, headSha: head, base: "deleted", baseSha: "f".repeat(40) }
    expect(await fetchPullRequest(local.dir, input)).toEqual({ ok: true, head })
    expect(hasObject(local, head)).toBe(true)
  })

  test("a head replaced by a force push gives the current one", async () => {
    const { local, head } = publishPr()
    expect(await fetchPullRequest(local.dir, { number: 7, headSha: "f".repeat(40) })).toEqual({ ok: true, head })
  })

  test("concurrent requests for the same pull request share one run", async () => {
    const { local } = publishPr()
    const first = fetchPullRequest(local.dir, { number: 7 })
    const second = fetchPullRequest(local.dir, { number: 7 })
    expect(second).toBe(first)
    await first
  })

  test("a missing pull request ref is reported unless its head is already here", async () => {
    const { local } = createRemotePair()
    expect(await fetchPullRequest(local.dir, { number: 9 })).toEqual({
      ok: false,
      output: "origin has no refs/pull/9/head",
    })
    const known = local.head()
    expect(await fetchPullRequest(local.dir, { number: 9, headSha: known })).toEqual({ ok: true, head: known })
  })

  test("an unreachable remote is reported unless the head is already here", async () => {
    const { local } = createRemotePair()
    local.git("remote", "set-url", "origin", "/nonexistent/remote.git")
    const result = await fetchPullRequest(local.dir, { number: 3 })
    expect(result.ok).toBe(false)
    expect(!result.ok && result.output).toContain("nonexistent")
    expect(await fetchPullRequest(local.dir, { number: 3, headSha: local.head() })).toEqual({
      ok: true,
      head: local.head(),
    })
  })

  test("uses the named remote", async () => {
    const { local, remote, head } = publishPr(4)
    local.git("remote", "add", "upstream", remote)
    expect(await fetchPullRequest(local.dir, { number: 4, remote: "upstream" })).toEqual({ ok: true, head })
  })

  test.each([0, -1, 1.5])("refuses pull request number %p", async (number) => {
    expect(await fetchPullRequest("/unused", { number })).toEqual({ ok: false, output: "Invalid pull request" })
  })

  test.each(["-origin", "a b", "../x"])("refuses remote %p", async (remote) => {
    expect(await fetchPullRequest("/unused", { number: 1, remote })).toEqual({ ok: false, output: "Invalid remote" })
  })
})
