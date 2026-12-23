import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { createRepo, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult } from "../../support/seams"
import { installHook } from "../changes/helpers"
import { changedDirectories, githubRemotePair, outputText } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => {
  host.events.length = 0
})

const switchTo = (directory: string, branch: string, options: { remote?: boolean; stash?: boolean } = {}) =>
  host.rpc.gitSwitch({
    directory,
    runID: "switch",
    branch,
    remote: !!options.remote,
    stash: options.stash,
  }) as Promise<GitResult>

/** A repository on `main` with a `feature` branch whose `README.md` differs. */
function withFeature() {
  const repo = createRepo({ files: { "README.md": "main\n", "other.txt": "other\n" } })
  repo.git("switch", "-q", "-c", "feature")
  repo.commit("Feature", { "README.md": "feature\n" })
  repo.git("switch", "-q", "main")
  return repo
}

describe("without stashing", () => {
  test("switches to a local branch and reports the folder changed", async () => {
    const repo = withFeature()
    const result = await switchTo(repo.dir, "feature")
    expect(result.ok).toBe(true)
    expect(repo.branch()).toBe("feature")
    expect(outputText(host.events, "switch")).toBe(result.output)
    expect(changedDirectories(host.events)).toEqual([repo.dir])
  })

  test("a remote branch creates a local tracking branch the first time", async () => {
    const { upstream, local } = githubRemotePair()
    upstream.git("switch", "-q", "-c", "topic")
    const tip = upstream.commit("Topic")
    upstream.git("push", "-q", "origin", "topic")
    local.git("fetch", "-q")
    expect((await switchTo(local.dir, "origin/topic", { remote: true })).ok).toBe(true)
    expect(local.branch()).toBe("topic")
    expect(local.head()).toBe(tip)
    expect(local.git("rev-parse", "--abbrev-ref", "topic@{upstream}")).toBe("origin/topic")
  })

  test("a remote branch with a local counterpart switches to the local branch as it is", async () => {
    const { upstream, local } = githubRemotePair()
    upstream.git("switch", "-q", "-c", "topic")
    upstream.commit("Topic")
    upstream.git("push", "-q", "origin", "topic")
    local.git("fetch", "-q")
    local.git("branch", "topic", "main")
    expect((await switchTo(local.dir, "origin/topic", { remote: true })).ok).toBe(true)
    expect(local.branch()).toBe("topic")
    expect(local.head()).toBe(local.git("rev-parse", "main"))
  })

  test("local changes in the way make git refuse the switch", async () => {
    const repo = withFeature()
    repo.write("README.md", "edited\n")
    const result = await switchTo(repo.dir, "feature")
    expect(result.ok).toBe(false)
    expect(result.output).toContain("README.md")
    expect(repo.branch()).toBe("main")
  })

  test("refuses a relative folder", async () => {
    expect(await switchTo("relative/folder", "main")).toEqual({ ok: false, output: "Not an absolute path." })
  })
})

describe("with a failing post-checkout hook", () => {
  const warning = "warning: Switched to feature, but its post-checkout hook failed."
  const withHook = () => {
    const repo = withFeature()
    installHook(repo, "post-checkout", 'echo "git-lfs was not found" >&2\nexit 2')
    return repo
  }

  test("a switch that happened counts as one, with a warning", async () => {
    const repo = withHook()
    const result = await switchTo(repo.dir, "feature")
    expect(result.ok).toBe(true)
    expect(result.output).toContain("git-lfs was not found")
    expect(result.output).toEndWith(warning)
    expect(repo.branch()).toBe("feature")
  })

  test("local changes are carried over and their backup is reported", async () => {
    const repo = withHook()
    repo.write("other.txt", "edited\n")
    const result = await switchTo(repo.dir, "feature", { stash: true })
    expect(result.ok).toBe(true)
    expect(result.output).toContain(warning)
    expect(repo.git("stash", "list", "--format=%H")).toBe(result.stashBackup!)
    expect(repo.branch()).toBe("feature")
    expect(repo.read("other.txt")).toBe("edited\n")
  })

  test("a switch git refused still fails", async () => {
    const repo = withHook()
    repo.write("README.md", "edited\n")
    expect((await switchTo(repo.dir, "feature")).ok).toBe(false)
    expect(repo.branch()).toBe("main")
  })
})

describe("stashing local changes", () => {
  test("with a clean working copy, switches without a stash", async () => {
    const repo = withFeature()
    const result = await switchTo(repo.dir, "feature", { stash: true })
    expect(result.ok).toBe(true)
    expect(result.stashBackup).toBeUndefined()
    expect(repo.branch()).toBe("feature")
  })

  test("carries local changes to the other branch and keeps the stash as a backup", async () => {
    const repo = withFeature()
    repo.write("other.txt", "edited\n")
    repo.write("new.txt", "untracked\n")
    const result = await switchTo(repo.dir, "feature", { stash: true })
    expect(result.ok).toBe(true)
    expect(repo.branch()).toBe("feature")
    expect(repo.read("other.txt")).toBe("edited\n")
    expect(repo.read("new.txt")).toBe("untracked\n")
    expect(result.output).toContain(
      `Reapplied local changes. Backup kept in stash ${result.stashBackup} (Loom switch to feature (`,
    )
    expect(repo.git("stash", "list", "--format=%H")).toBe(result.stashBackup!)
    expect(changedDirectories(host.events)).toEqual([repo.dir])
  })

  test("a remote branch's stash is named after the branch it switches to", async () => {
    const { upstream, local } = githubRemotePair()
    upstream.git("switch", "-q", "-c", "topic")
    upstream.commit("Topic")
    upstream.git("push", "-q", "origin", "topic")
    local.git("fetch", "-q")
    local.write("scratch.txt", "x")
    const result = await switchTo(local.dir, "origin/topic", { remote: true, stash: true })
    expect(result.ok).toBe(true)
    expect(result.output).toContain("(Loom switch to origin/topic (")
    expect(local.branch()).toBe("topic")
  })

  test("a failed switch puts the local changes back on the original branch", async () => {
    const repo = withFeature()
    repo.write("other.txt", "edited\n")
    const result = await switchTo(repo.dir, "missing", { stash: true })
    expect(result.ok).toBe(false)
    expect(result.stashBackup).toBeUndefined()
    expect(repo.branch()).toBe("main")
    expect(repo.read("other.txt")).toBe("edited\n")
  })

  test("local changes that conflict with the other branch stay in the stash", async () => {
    const repo = withFeature()
    repo.write("README.md", "edited\n")
    const result = await switchTo(repo.dir, "feature", { stash: true })
    expect(result).toMatchObject({ ok: false, mergeStep: "reapply" })
    expect(result.output).toContain("error: Switched, but couldn't reapply local changes. Stash")
    expect(repo.branch()).toBe("feature")
    expect(repo.git("show", `${result.stashBackup}:README.md`)).toBe("edited")
  })

  test("refuses to stash while a merge is in progress", async () => {
    const repo = withFeature()
    repo.commit("Main change", { "README.md": "main change\n" })
    expect(() => repo.git("merge", "-q", "feature")).toThrow()
    const result = await switchTo(repo.dir, "feature", { stash: true })
    expect(result).toEqual({ ok: false, output: "error: Finish or abort the merge first." })
  })

  test("switches around a nested repository, which git can't stash, and reapplies the other changes", async () => {
    const repo = withFeature()
    repo.git("init", "-q", "nested")
    repo.write("nested/file.txt", "x")
    repo.write("other.txt", "edited\n")
    expect(await switchTo(repo.dir, "feature", { stash: true })).toMatchObject({
      ok: true,
      stashBackup: repo.git("rev-parse", "stash@{0}"),
    })
    expect(repo.branch()).toBe("feature")
    expect(repo.read("other.txt")).toBe("edited\n")
    expect(repo.read("nested/file.txt")).toBe("x")
  })

  test("refuses a folder outside any repository", async () => {
    expect(await switchTo(tempDir("plain"), "main", { stash: true })).toEqual({
      ok: false,
      output: "error: Couldn't identify the repository.",
    })
  })
})
