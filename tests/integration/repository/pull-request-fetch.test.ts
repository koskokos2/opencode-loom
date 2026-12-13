import { afterEach, beforeAll, expect, test } from "bun:test"
import { createRepo, git } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { githubBare, githubRemotePair } from "./helpers"

type PrFetch = { ok: boolean; head?: string; reason?: string; output?: string }

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => {
  host.events.length = 0
})

/** Publishes the upstream's current commit as PR `number`'s head on the remote, as GitHub does. */
const publishPr = (upstream: { git: (...args: string[]) => string }, number: number) =>
  upstream.git("push", "-q", "origin", `HEAD:refs/pull/${number}/head`)

const fetchPr = (input: {
  directory: string
  repo?: string
  number?: number
  headSha?: string
  base?: string
  baseSha?: string
}) => host.rpc.gitFetchPr({ repo: "acme/web", number: 7, ...input }) as Promise<PrFetch>

test("fetches the PR head from the origin it belongs to", async () => {
  const { upstream, local } = githubRemotePair()
  upstream.git("switch", "-q", "-c", "contribution")
  const head = upstream.commit("Contribution")
  publishPr(upstream, 7)
  expect(await fetchPr({ directory: local.dir, repo: "Acme/Web" })).toEqual({ ok: true, head })
  expect(local.git("cat-file", "-t", head)).toBe("commit")
})

test("fetches the PR's base when its exact commit isn't local", async () => {
  const { upstream, local } = githubRemotePair()
  upstream.git("switch", "-q", "-c", "develop")
  const baseSha = upstream.commit("Develop")
  upstream.git("push", "-q", "origin", "develop")
  upstream.git("switch", "-q", "-c", "contribution", "main")
  const head = upstream.commit("Contribution")
  publishPr(upstream, 7)
  expect(await fetchPr({ directory: local.dir, base: "develop", baseSha })).toEqual({ ok: true, head })
  expect(local.git("rev-parse", "origin/develop")).toBe(baseSha)
})

test("a fork's clone fetches from the remote holding the PR's repository", async () => {
  const { upstream } = githubRemotePair("acme/web")
  upstream.git("switch", "-q", "-c", "contribution")
  const head = upstream.commit("Contribution")
  publishPr(upstream, 7)
  const fork = createRepo()
  fork.git("remote", "add", "origin", githubBare("octo/web"))
  fork.git("remote", "add", "upstream", git(upstream.dir, "remote", "get-url", "origin"))
  expect(await fetchPr({ directory: fork.dir })).toEqual({ ok: true, head })
})

test("a PR the remote doesn't list fails, unless its head is already local", async () => {
  const { local } = githubRemotePair()
  expect(await fetchPr({ directory: local.dir, number: 9 })).toEqual({
    ok: false,
    reason: "error",
    output: "origin has no refs/pull/9/head",
  })
  const headSha = local.head()
  expect(await fetchPr({ directory: local.dir, number: 9, headSha })).toEqual({ ok: true, head: headSha })
})

test("a folder whose remotes are other repositories is a mismatch naming its origin", async () => {
  const { local } = githubRemotePair()
  expect(await fetchPr({ directory: local.dir, repo: "octo/other" })).toEqual({
    ok: false,
    reason: "mismatch",
    output: "acme/web",
  })
  expect(await fetchPr({ directory: createRepo().dir })).toEqual({ ok: false, reason: "mismatch", output: "" })
})

test("refuses a relative folder", async () => {
  expect(await fetchPr({ directory: "relative/folder" })).toEqual({
    ok: false,
    reason: "error",
    output: "Not an absolute path.",
  })
})
