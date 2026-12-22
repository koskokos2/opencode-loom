import { beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import type { BranchCommits, ChangedFile, PrFetch } from "../../support/seams"
import { createRepo, openRepo, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

const topicBranch = () => {
  const repo = createRepo()
  repo.git("switch", "-q", "-c", "topic")
  const first = repo.commit("First", { "a.txt": "a\n" })
  const second = repo.commit("Second", { "b.txt": "b\n" })
  return { repo, first, second }
}

describe("branch commits over RPC", () => {
  test("lists the branch's commits against its base", async () => {
    const { repo, first, second } = topicBranch()
    repo.git("branch", "develop", first)
    const all = (await host.rpc.gitCommits({ directory: repo.dir }, host.signal())) as BranchCommits
    expect(all.base).toBe("main")
    expect(all.commits.map((commit) => commit.sha)).toEqual([second, first])
    const fromDevelop = (await host.rpc.gitCommits(
      { directory: repo.dir, base: "develop", baseSha: first, head: second },
      host.signal(),
    )) as BranchCommits
    expect(fromDevelop).toMatchObject({ base: "develop", baseSha: first, head: second, added: 1, deleted: 0 })
  })

  test("a relative folder is refused", async () => {
    expect(() => host.rpc.gitCommits({ directory: "repo" }, host.signal())).toThrow("Not an absolute path.")
  })
})

describe("range files over RPC", () => {
  test("lists the files changed between two commits", async () => {
    const { repo, first, second } = topicBranch()
    const result = (await host.rpc.gitRangeFiles({ directory: repo.dir, from: first, to: second }, host.signal())) as {
      files: ChangedFile[]
      total: number
    }
    expect(result).toEqual({
      files: [
        {
          path: "b.txt",
          staged: "A",
          stagedAdded: 1,
          stagedDeleted: 0,
          unstagedAdded: 0,
          unstagedDeleted: 0,
          binary: false,
        },
      ],
      total: 1,
    })
  })

  test("a relative folder or a symbolic revision is refused", async () => {
    const { repo, second } = topicBranch()
    await expect(
      host.rpc.gitRangeFiles({ directory: "repo", from: second, to: second }, host.signal()),
    ).rejects.toThrow("Not an absolute path.")
    await expect(
      host.rpc.gitRangeFiles({ directory: repo.dir, from: "main", to: second }, host.signal()),
    ).rejects.toThrow("Invalid revision")
  })
})

describe("comparing HEAD with a commit over RPC", () => {
  test("counts commits on each side", async () => {
    const { repo, first } = topicBranch()
    repo.git("switch", "-q", "main")
    const other = repo.commit("Main work", { "m.txt": "m\n" })
    repo.git("switch", "-q", "topic")
    expect(await host.rpc.gitCompare({ directory: repo.dir, sha: other }, host.signal())).toEqual({
      ahead: 2,
      behind: 1,
      branch: "topic",
    })
    expect(await host.rpc.gitCompare({ directory: repo.dir, sha: first }, host.signal())).toEqual({
      ahead: 1,
      behind: 0,
      branch: "topic",
    })
    repo.git("switch", "-q", "--detach")
    expect(await host.rpc.gitCompare({ directory: repo.dir, sha: first }, host.signal())).toEqual({
      ahead: 1,
      behind: 0,
    })
  })

  test("anything it can't compare gives no counts", async () => {
    const { repo, first } = topicBranch()
    expect(await host.rpc.gitCompare({ directory: repo.dir, sha: first.slice(0, 12) }, host.signal())).toEqual({})
    expect(await host.rpc.gitCompare({ directory: repo.dir, sha: "f".repeat(40) }, host.signal())).toEqual({})
    expect(await host.rpc.gitCompare({ directory: "repo", sha: first }, host.signal())).toEqual({})
  })
})

describe("fetching a pull request over RPC", () => {
  // The bare remote's path ends in github.com/acme/web.git, so the plugin reads it as that GitHub repository.
  const githubClone = () => {
    const remote = join(tempDir("hosted"), "github.com", "acme", "web.git")
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote])
    const author = createRepo({ name: "author" })
    author.git("remote", "add", "origin", remote)
    author.git("push", "-q", "origin", "main")
    const head = author.commit("PR work", { "pr.txt": "p\n" })
    author.git("push", "-q", "origin", "HEAD:refs/pull/12/head")
    const clone = join(tempDir("clone"), "web")
    execFileSync("git", ["clone", "-q", remote, clone])
    return { clone: openRepo(clone), head }
  }

  test("fetches the head from the remote that hosts the repository", async () => {
    const { clone, head } = githubClone()
    clone.git("remote", "rename", "origin", "upstream")
    expect(await host.rpc.gitFetchPr({ directory: clone.dir, repo: "ACME/web", number: 12 })).toEqual({
      ok: true,
      head,
    })
  })

  test("a folder of another repository is a mismatch naming its own repository", async () => {
    const { clone } = githubClone()
    const result = (await host.rpc.gitFetchPr({ directory: clone.dir, repo: "octo/other", number: 12 })) as PrFetch
    expect(result).toEqual({ ok: false, reason: "mismatch", output: "acme/web" })
  })

  test("a missing pull request is an error", async () => {
    const { clone } = githubClone()
    expect(await host.rpc.gitFetchPr({ directory: clone.dir, repo: "acme/web", number: 13 })).toEqual({
      ok: false,
      reason: "error",
      output: "origin has no refs/pull/13/head",
    })
  })

  test("a relative folder is refused", async () => {
    expect(await host.rpc.gitFetchPr({ directory: "web", repo: "acme/web", number: 1 })).toEqual({
      ok: false,
      reason: "error",
      output: "Not an absolute path.",
    })
  })
})
