import { beforeAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createRemotePair, createRepo, openRepo, tempDir, type Repo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult } from "../../support/seams"
import { statusLines } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

const pull = (directory: string, stash = false) =>
  host.rpc.gitPull({ directory, runID: "run", stash }) as Promise<GitResult>
const rebase = (directory: string, stash = false) =>
  host.rpc.gitMergeBase({
    directory,
    runID: "run",
    branch: "feature",
    base: "main",
    stash,
    rebase: true,
  }) as Promise<GitResult>
const switchTo = (directory: string, branch: string, options: { stash?: boolean; remote?: boolean } = {}) =>
  host.rpc.gitSwitch({ directory, runID: "run", branch, remote: false, ...options }) as Promise<GitResult>
const state = (repo: Repo) => [repo.head(), repo.branch(), statusLines(repo.dir), repo.git("stash", "list")]

const RULES = "*.env\ndist/\nnode_modules/\n.DS_Store\n"
const commitForced = (repo: Repo, message: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) repo.write(file, text)
  repo.git("add", "-f", ...Object.keys(files))
  repo.git("commit", "-q", "-m", message)
}

describe("a rebase that replays commits with a file the branch no longer tracks", () => {
  /** `feature` adds `file` and then stops tracking it, while `main` moves on. */
  const replayed = (file: string) => {
    const pair = createRemotePair({ ".gitignore": RULES, "a.txt": "a\n" })
    pair.local.git("switch", "-q", "-c", "feature")
    commitForced(pair.local, "Add by accident", { [file]: "old\n" })
    pair.local.git("rm", "-q", "--cached", file)
    pair.local.git("commit", "-q", "-m", "Stop tracking")
    pair.local.write(file, "mine\n")
    return pair
  }
  const advance = (upstream: Repo, local: Repo) => {
    upstream.commit("Remote change", { "remote.txt": "remote\n" })
    upstream.git("push", "-q")
    local.git("fetch", "-q")
  }

  for (const file of ["local.env", "dist/deep/app.js"])
    for (const stash of [false, true])
      test(`is refused for ${file} ${stash ? "before stashing" : "on a clean checkout"}`, async () => {
        const { upstream, local } = replayed(file)
        advance(upstream, local)
        if (stash) local.write("a.txt", "edited\n")
        const before = state(local)
        const result = await rebase(local.dir, stash)
        expect(result.ok).toBe(false)
        expect(result.output).toContain(`Nothing was changed. Rebasing would delete ${file}`)
        expect([state(local), local.read(file)]).toEqual([before, "mine\n"])
      })

  test("stops a rebasing pull too", async () => {
    const { upstream, local } = replayed("local.env")
    local.git("branch", "-q", "--set-upstream-to=origin/main")
    local.git("config", "pull.rebase", "true")
    upstream.commit("Remote change", { "remote.txt": "remote\n" })
    upstream.git("push", "-q")
    const before = state(local)
    const result = await pull(local.dir)
    expect(result.ok).toBe(false)
    expect(result.output).toContain("Rebasing would delete local.env")
    expect([state(local), local.read("local.env")]).toEqual([before, "mine\n"])
  })

  test("goes ahead when the base already has those commits as copies", async () => {
    const { upstream, local } = replayed("local.env")
    const [remove, add] = local.git("log", "-2", "--format=%H").split("\n")
    upstream.commit("Remote change", { "remote.txt": "remote\n" })
    upstream.git("fetch", "-q", local.dir, "feature")
    upstream.git("cherry-pick", add, remove)
    upstream.git("push", "-q")
    local.git("fetch", "-q")
    expect(await rebase(local.dir)).toMatchObject({ ok: true })
    expect([local.read("local.env"), local.read("remote.txt")]).toEqual(["mine\n", "remote\n"])
  })

  test("goes ahead for a file that is made again, and for one the branch still tracks", async () => {
    const { upstream, local } = replayed(".DS_Store")
    commitForced(local, "Track", { "kept.env": "one\n" })
    commitForced(local, "Edit", { "kept.env": "two\n" })
    advance(upstream, local)
    expect(await rebase(local.dir)).toMatchObject({ ok: true })
    expect(local.read("kept.env")).toBe("two\n")
  })
})

describe("a switch to a branch that tracks an ignored file", () => {
  /** `other` tracks `files`, which `main` ignores and doesn't have. */
  const branches = (files: Record<string, string>) => {
    const repo = createRepo({ files: { ".gitignore": RULES, "a.txt": "a\n" } })
    repo.git("switch", "-q", "-c", "other")
    commitForced(repo, "Track", files)
    repo.git("switch", "-q", "main")
    return repo
  }

  for (const stash of [false, true])
    test(`is refused${stash ? " before stashing" : ""}, naming the file`, async () => {
      const repo = branches({ "local.env": "theirs\n", "dist/app.js": "built\n" })
      repo.write("local.env", "mine\n").write("dist/app.js", "built\n").write("node_modules/p/i.js", "i\n")
      if (stash) repo.write("a.txt", "edited\n")
      const before = state(repo)
      const result = await switchTo(repo.dir, "other", { stash })
      expect(result).toEqual({
        ok: false,
        output:
          "error: Nothing was changed. Checking out other would overwrite local.env, which is ignored here but tracked there. Move it out of the repository, switch, then put it back.",
      })
      expect([state(repo), repo.read("local.env")]).toEqual([before, "mine\n"])
    })

  test("is refused for a remote branch", async () => {
    const { upstream, local } = createRemotePair({ ".gitignore": RULES })
    upstream.git("switch", "-q", "-c", "topic")
    commitForced(upstream, "Track", { "local.env": "theirs\n" })
    upstream.git("push", "-q", "origin", "topic")
    local.git("fetch", "-q")
    local.write("local.env", "mine\n")
    expect((await switchTo(local.dir, "origin/topic", { remote: true })).ok).toBe(false)
    expect([local.branch(), local.read("local.env")]).toEqual(["main", "mine\n"])
  })

  test("is refused when a file takes an ignored folder's place", async () => {
    const repo = branches({ dist: "file\n" })
    repo.write("dist/report.txt", "mine\n")
    expect((await switchTo(repo.dir, "other")).output).toContain("would overwrite dist/, which")
    expect(repo.read("dist/report.txt")).toBe("mine\n")
  })

  for (const linked of [false, true])
    test(`looks at the same paths from a subfolder${linked ? " of a linked worktree" : ""}`, async () => {
      const main = branches({ "local.env": "theirs\n", "config.json": "theirs\n" })
      main.commit("Subfolder", { ".gitignore": `${RULES}packages/a/config.json\n`, "packages/a/x.txt": "x\n" })
      const top = linked ? join(tempDir("linked"), "checkout") : main.dir
      if (linked) main.git("worktree", "add", "-q", "-b", "linked", top)
      const repo = openRepo(top)
      repo.write("local.env", "mine\n").write("packages/a/config.json", "mine\n")
      const folder = repo.path("packages/a")
      const refused = await switchTo(folder, "other")
      expect(refused.output).toContain("would overwrite local.env, which is ignored here")
      expect(repo.read("local.env")).toBe("mine\n")
      repo.remove("local.env")
      expect(await switchTo(folder, "other")).toMatchObject({ ok: true })
      expect([repo.branch(), repo.read("config.json"), repo.read("packages/a/config.json")]).toEqual([
        "other",
        "theirs\n",
        "mine\n",
      ])
    })

  test("goes ahead for identical files whose names git would quote", async () => {
    const files = { '"a".env': "a\n", "b\\c.env": "b\n", "d\ne.env": "d\n", "f\r.env": "f\n", "é.env": "e\n" }
    const repo = branches(files)
    for (const [file, text] of Object.entries(files)) repo.write(file, text)
    expect(await switchTo(repo.dir, "other")).toMatchObject({ ok: true })
  })

  test("goes ahead for identical files, installed packages and ignored files beside tracked ones", async () => {
    const repo = branches({ "local.env": "same\n", "node_modules/p/i.js": "theirs\n", "dist/new.js": "new\n" })
    repo.write("local.env", "same\n").write("node_modules/p/i.js", "mine\n").write("dist/old.js", "old\n")
    expect(await switchTo(repo.dir, "other")).toMatchObject({ ok: true })
    expect([repo.branch(), repo.read("dist/old.js")]).toEqual(["other", "old\n"])
  })
})

describe("a pull that brings in a file ignored here", () => {
  const incoming = (diverged: boolean, theirs = "theirs\n") => {
    const pair = createRemotePair({ ".gitignore": RULES, "a.txt": "a\n" })
    pair.local.git("config", "pull.rebase", "false")
    if (diverged) pair.local.commit("Local change", { "local.txt": "local\n" })
    commitForced(pair.upstream, "Track", { "local.env": theirs })
    pair.upstream.git("push", "-q")
    pair.local.write("local.env", "mine\n")
    return pair
  }

  for (const diverged of [false, true])
    for (const stash of [false, true])
      test(`is refused ${diverged ? "when it merges" : "when it fast-forwards"}${stash ? ", before stashing" : ""}`, async () => {
        const { local } = incoming(diverged)
        if (stash) local.write("a.txt", "edited\n")
        const before = state(local)
        const result = await pull(local.dir, stash)
        expect(result.ok).toBe(false)
        expect(result.output).toContain("Nothing was changed. Pulling would overwrite local.env, which is ignored here")
        expect([state(local), local.read("local.env")]).toEqual([before, "mine\n"])
      })

  test("goes ahead when the file is the same", async () => {
    for (const diverged of [false, true]) {
      const { upstream, local } = incoming(diverged, "mine\n")
      expect(await pull(local.dir)).toMatchObject({ ok: true })
      expect(local.git("merge-base", "HEAD", upstream.head())).toBe(upstream.head())
    }
  })
})

describe("a pull is what git's own would be", () => {
  for (const [name, diverged, settings, parents] of [
    ["a merge", true, ["pull.rebase=false"], 3],
    ["a merge without fast-forward", false, ["pull.ff=false"], 3],
    ["a fast-forward", false, [], 2],
    ["a rebase without commits to replay", false, ["pull.rebase=true"], 2],
  ] as const)
    test(`${name}, and contacts the remote once`, async () => {
      const { remote, upstream, local } = createRemotePair()
      const log = join(tempDir("log"), "fetches")
      const pack = join(tempDir("pack"), "upload-pack")
      writeFileSync(pack, `#!/bin/sh\necho fetch >> '${log}'\nexec git upload-pack "$@"\n`, { mode: 0o755 })
      if (diverged) local.commit("Local change", { "local.txt": "local\n" })
      upstream.commit("Remote change", { "remote.txt": "remote\n" })
      upstream.git("push", "-q")
      const control = join(tempDir("control"), "checkout")
      local.git("worktree", "add", "-q", "-b", "control", control)
      local.git("branch", "-q", "--set-upstream-to=origin/main", "control")
      for (const setting of settings) local.git("config", ...(setting.split("=") as [string, string]))
      local.git("-C", control, "pull", "-q")
      local.git("config", "remote.origin.uploadpack", pack)
      expect(await pull(local.dir)).toMatchObject({ ok: true })
      const describeHead = (branch: string) => local.git("log", "-1", "--format=%T %P %s", branch)
      expect(describeHead("main")).toBe(describeHead("control").replace(/ into control$/, ""))
      expect(local.git("rev-list", "--parents", "-1", "main").split(" ")).toHaveLength(parents)
      expect(local.git("reflog", "-1", "--format=%gs", "main")).toMatch(
        /^pull --progress(?:: Fast-forward| \(finish\).*|: Merge made by .*)$/,
      )
      expect(readFileSync(log, "utf8")).toBe("fetch\n")
      expect(remote).toBeTruthy()
    })

  test("a branch whose remote counterpart is gone changes nothing", async () => {
    const { upstream, local } = createRemotePair()
    local.git("switch", "-q", "-c", "topic")
    local.git("push", "-q", "-u", "origin", "topic")
    upstream.git("push", "-q", "origin", ":topic")
    upstream.commit("Remote change", { "remote.txt": "remote\n" })
    upstream.git("push", "-q")
    const before = state(local)
    const result = await pull(local.dir)
    expect(result.ok).toBe(false)
    expect(result.output).toContain("no such ref was fetched")
    expect(state(local)).toEqual(before)
  })
})

describe("a pull while something else fetches in the folder", () => {
  /** `main` is behind, and `hook` fetches somebody's branch in between, once. */
  const interrupted = (hook: string, condition = "") => {
    const pair = createRemotePair({ "a.txt": "a\n", ".gitignore": RULES })
    pair.upstream.git("switch", "-q", "-c", "other")
    pair.upstream.commit("Other", { "other.txt": "other\n" })
    pair.upstream.git("push", "-q", "origin", "other")
    pair.upstream.git("switch", "-q", "main")
    pair.upstream.commit("Remote change", { "remote.txt": "remote\n" })
    pair.upstream.git("push", "-q")
    const done = join(tempDir("hook"), "done")
    writeFileSync(
      pair.local.path(`.git/hooks/${hook}`),
      `#!/bin/sh\n${condition}\n[ -e '${done}' ] && exit 0\n: > '${done}'\ngit fetch -q origin other\n${hook === "pre-auto-gc" ? "exit 1" : ""}\n`,
      { mode: 0o755 },
    )
    return { ...pair, fetched: () => existsSync(done) }
  }

  for (const [name, diverged, mode] of [
    ["fast-forwards", false, "false"],
    ["merges", true, "false"],
    ["rebases", true, "true"],
  ] as const) {
    test(`${name} to the commit it checked`, async () => {
      const { upstream, local, fetched } = interrupted("reference-transaction", `grep -q refs/stash || exit 0`)
      local.git("config", "pull.rebase", mode)
      if (diverged) local.commit("Local change", { "local.txt": "local\n" })
      local.write("a.txt", "edited\n")
      expect(await pull(local.dir, true)).toMatchObject({ ok: true })
      expect(fetched()).toBe(true)
      expect(local.git("merge-base", "HEAD", upstream.head())).toBe(upstream.head())
      expect([existsSync(local.path("other.txt")), local.read("a.txt")]).toEqual([false, "edited\n"])
    })

    test(`${name} to its upstream when that fetch comes before the check`, async () => {
      const { upstream, local, fetched } = interrupted("pre-auto-gc")
      for (const setting of ["maintenance.strategy=gc", "gc.autoDetach=false", "maintenance.autoDetach=false"])
        local.git("config", ...(setting.split("=") as [string, string]))
      for (const [key, value] of [
        ["fetch.unpackLimit", "1"],
        ["gc.autoPackLimit", "1"],
        ["pull.rebase", mode],
      ])
        local.git("config", key, value)
      if (diverged) local.commit("Local change", { "local.txt": "local\n" })
      local.git("repack", "-q")
      local.git("commit", "-q", "--allow-empty", "-m", "Another pack")
      local.git("repack", "-q")
      if (!diverged) local.git("reset", "-q", "--hard", "origin/main")
      expect(await pull(local.dir)).toMatchObject({ ok: true })
      expect(fetched()).toBe(true)
      expect(local.git("merge-base", "HEAD", upstream.head())).toBe(upstream.head())
      expect(existsSync(local.path("other.txt"))).toBe(false)
    })
  }
})

describe("a pull that replays commits", () => {
  test("leaves out those the upstream has since rewritten, like git's own", async () => {
    const { upstream, local } = createRemotePair()
    upstream.commit("Draft", { "draft.txt": "draft\n" })
    upstream.git("push", "-q")
    local.git("pull", "-q")
    local.commit("Local change", { "local.txt": "local\n" })
    upstream.write("draft.txt", "final\n").git("commit", "-q", "-a", "--amend", "-m", "Final")
    upstream.git("push", "-q", "-f")
    local.git("config", "pull.rebase", "true")
    expect(await pull(local.dir)).toMatchObject({ ok: true })
    expect(local.git("log", "-3", "--format=%s").split("\n")).toEqual(["Local change", "Final", "Initial"])
  })
})

test("a pull only fast-forwards with that setting, even when rebasing is on", async () => {
  const { upstream, local } = createRemotePair()
  local.git("config", "pull.rebase", "true")
  local.git("config", "pull.ff", "only")
  local.commit("Local change", { "local.txt": "local\n" })
  upstream.commit("Remote change", { "remote.txt": "remote\n" })
  upstream.git("push", "-q")
  const before = state(local)
  const result = await pull(local.dir)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("Not possible to fast-forward")
  expect(state(local)).toEqual(before)
})

describe("a remote that is fetched straight into local branches", () => {
  const mirrored = () => {
    const pair = createRemotePair({ ".gitignore": RULES, "a.txt": "a\n" })
    pair.local.git("config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*")
    return pair
  }

  test("is pulled, with local edits too", async () => {
    for (const stash of [false, true]) {
      const { upstream, local } = mirrored()
      upstream.commit("Remote change", { "remote.txt": "remote\n" })
      upstream.git("push", "-q")
      if (stash) local.write("a.txt", "edited\n")
      expect(await pull(local.dir, stash)).toMatchObject({ ok: true })
      expect([local.head(), local.read("remote.txt")]).toEqual([upstream.head(), "remote\n"])
      expect(local.read("a.txt")).toBe(stash ? "edited\n" : "a\n")
    }
  })

  test("still isn't pulled over an ignored file", async () => {
    const { upstream, local } = mirrored()
    commitForced(upstream, "Track", { "local.env": "theirs\n" })
    upstream.git("push", "-q")
    local.write("local.env", "mine\n")
    const before = state(local)
    expect((await pull(local.dir)).output).toContain("Pulling would overwrite local.env")
    expect([state(local), local.read("local.env")]).toEqual([before, "mine\n"])
  })
})

describe("staged trailing spaces with a setting for whitespace errors", () => {
  for (const setting of ["fix", "error"])
    for (const nested of [false, true])
      test(`come back from a backup and a stashed switch (${setting}${nested ? ", beside a nested repository" : ""})`, async () => {
        const repo = createRepo({ files: { "a.txt": "one  \ntwo\n" } })
        repo.git("branch", "other")
        repo.git("config", "apply.whitespace", setting)
        repo.write("a.txt", "one  \ntwo  \n").git("add", "a.txt")
        repo.write("a.txt", "one  \ntwo  \nthree  \n")
        if (nested) repo.git("init", "-q", "tool")
        if (nested) repo.write("tool/file.txt", "inside\n")
        const before = [statusLines(repo.dir), repo.git("rev-parse", ":a.txt"), repo.read("a.txt")]
        const now = () => [statusLines(repo.dir), repo.git("rev-parse", ":a.txt"), repo.read("a.txt")]
        expect(await switchTo(repo.dir, "other", { stash: true })).toMatchObject({ ok: true })
        expect(now()).toEqual(before)
        const discarded = (await host.rpc.gitDiscardAll({ directory: repo.dir })) as GitResult
        const restored = (await host.rpc.gitRestoreBackup({
          directory: repo.dir,
          sha: discarded.stashBackup!,
          separate: false,
        })) as GitResult
        expect(restored.ok).toBe(true)
        expect(now()).toEqual(before)
        expect(existsSync(repo.path("tool"))).toBe(nested)
      })
})
