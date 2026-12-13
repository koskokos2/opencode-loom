import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { ghCalls, resetGh } from "../../support/fake-gh"
import { createRepo, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { folderRepos, remotesOf, repoOf } from "../../support/seams"
import { cloneOf } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

describe("repoOf", () => {
  test.each([
    "git@github.com:acme/web.git",
    "https://github.com/acme/web",
    "https://github.com/acme/web.git",
    "ssh://git@github.com/acme/web.git",
  ])("finds the GitHub repo of an origin at %s", async (url) => {
    expect(await repoOf(cloneOf(url).dir)).toBe("acme/web")
  })

  test("finds nothing for an origin outside GitHub", async () => {
    expect(await repoOf(cloneOf("git@gitlab.com:acme/web.git").dir)).toBeUndefined()
  })

  test("finds nothing without an origin, or outside a repository", async () => {
    const withoutOrigin = createRepo()
    withoutOrigin.git("remote", "add", "upstream", "https://github.com/acme/web.git")
    expect(await repoOf(withoutOrigin.dir)).toBeUndefined()
    expect(await repoOf(tempDir("plain"))).toBeUndefined()
  })

  test("remembers a folder's repo even after its origin changes", async () => {
    const clone = cloneOf("https://github.com/acme/web.git")
    expect(await repoOf(clone.dir)).toBe("acme/web")
    clone.git("remote", "set-url", "origin", "https://github.com/acme/other.git")
    expect(await repoOf(clone.dir)).toBe("acme/web")
  })

  test("remembers that a folder has no GitHub repo", async () => {
    const clone = createRepo()
    expect(await repoOf(clone.dir)).toBeUndefined()
    clone.git("remote", "add", "origin", "https://github.com/acme/web.git")
    expect(await repoOf(clone.dir)).toBeUndefined()
  })

  test("never asks gh", async () => {
    await repoOf(cloneOf("https://github.com/acme/web.git").dir)
    expect(ghCalls()).toEqual([])
  })
})

describe("remotesOf", () => {
  test("lists each GitHub remote once, origin first, and skips other hosts", async () => {
    const clone = cloneOf("git@github.com:acme/web.git", {
      alpha: "https://github.com/octo/web.git",
      mirror: "https://gitlab.com/acme/web.git",
      zeta: "ssh://git@github.com/bob/web",
    })
    clone.git("remote", "set-url", "--push", "alpha", "https://github.com/push-only/web.git")
    expect(await remotesOf(clone.dir)).toEqual([
      { name: "origin", repo: "acme/web" },
      { name: "alpha", repo: "octo/web" },
      { name: "zeta", repo: "bob/web" },
    ])
  })

  test("lists nothing outside a repository", async () => {
    expect(await remotesOf(tempDir("plain"))).toEqual([])
  })

  test("reads the remotes again once a minute has passed", async () => {
    const clone = cloneOf("https://github.com/acme/web.git")
    const realNow = Date.now
    try {
      expect(await remotesOf(clone.dir)).toEqual([{ name: "origin", repo: "acme/web" }])
      clone.git("remote", "add", "fork", "https://github.com/octo/web.git")
      expect(await remotesOf(clone.dir)).toEqual([{ name: "origin", repo: "acme/web" }])
      const later = realNow() + 61_000
      Date.now = () => later
      expect(await remotesOf(clone.dir)).toEqual([
        { name: "origin", repo: "acme/web" },
        { name: "fork", repo: "octo/web" },
      ])
    } finally {
      Date.now = realNow
    }
  })
})

describe("folderRepos", () => {
  test("groups folders by their GitHub repo and lists the repos in order", async () => {
    const web1 = cloneOf("https://github.com/acme/web.git").dir
    const api = cloneOf("git@github.com:acme/api.git").dir
    const web2 = cloneOf("ssh://git@github.com/acme/web").dir
    const other = cloneOf("https://gitlab.com/acme/web.git").dir
    expect(await folderRepos([web1, api, web2, other])).toEqual({
      folders: { "acme/web": [web1, web2], "acme/api": [api] },
      list: ["acme/api", "acme/web"],
    })
  })

  test("is empty without folders", async () => {
    expect(await folderRepos([])).toEqual({ folders: {}, list: [] })
  })
})

describe("githubFolderRepos", () => {
  test("reports each absolute folder's origin repo and all its GitHub remotes", async () => {
    const both = cloneOf("https://github.com/acme/web.git", { fork: "https://github.com/octo/web.git" }).dir
    const forkOnly = createRepo()
    forkOnly.git("remote", "add", "upstream", "https://github.com/acme/api.git")
    const none = cloneOf("https://gitlab.com/acme/web.git").dir
    const result = await host.rpc.githubFolderRepos(
      { directories: [both, forkOnly.dir, none, "relative/path"] },
      host.signal(),
    )
    expect(result).toEqual({
      repos: { [both]: "acme/web" },
      remotes: { [both]: ["acme/web", "octo/web"], [forkOnly.dir]: ["acme/api"] },
    })
  })
})
