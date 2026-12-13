import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { createRepo, git, openRepo, tempDir } from "../../support/git-fixture"
import type { GitCheck, GitState } from "../../support/seams"
import type { LoomEvent, PluginHost } from "../../support/plugin-host"

export type StateResult = { states: GitState[]; checks: GitCheck[] }

export const context = () => ({ signal: new AbortController().signal })

export async function waitFor(check: () => boolean, ms = 10_000) {
  const started = performance.now()
  while (!check()) {
    if (performance.now() - started > ms) throw new Error("Timed out")
    await Bun.sleep(10)
  }
}

/**
 * A bare remote whose path ends in `github.com/<slug>.git`, so the plugin reads it as that GitHub repository, with
 * `main` pushed from `upstream`, and `local`, a clone of it that works as the user's checkout.
 */
export function githubRemotePair(slug = "acme/web", files?: Record<string, string>) {
  const remote = join(tempDir("gh"), "github.com", `${slug}.git`)
  mkdirSync(remote, { recursive: true })
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], { stdio: "pipe" })
  const upstream = createRepo({ files, name: "upstream" })
  upstream.git("remote", "add", "origin", remote)
  upstream.git("push", "-q", "-u", "origin", "main")
  const clonePath = join(tempDir("clone"), "checkout")
  execFileSync("git", ["clone", "-q", remote, clonePath], { stdio: "pipe" })
  return { remote, upstream, local: openRepo(clonePath) }
}

/** A bare repository at a path the plugin reads as the GitHub repository `slug`. */
export function githubBare(slug: string) {
  const remote = join(tempDir("gh"), "github.com", `${slug}.git`)
  mkdirSync(remote, { recursive: true })
  git(remote, "init", "-q", "--bare", "-b", "main")
  return remote
}

export const outputText = (events: LoomEvent[], runID: string) =>
  events
    .filter((event) => event.event === "output" && (event.data as { runID: string }).runID === runID)
    .map((event) => (event.data as { text: string }).text)
    .join("")

export const changedDirectories = (events: LoomEvent[]) =>
  events.filter((event) => event.event === "changed").map((event) => (event.data as { directory: string }).directory)

export async function stateOf(host: PluginHost, directory: string, extra: Record<string, unknown> = {}) {
  const result = (await host.rpc.gitState(
    { directories: [directory], fresh: true, ...extra },
    context(),
  )) as StateResult
  return result.states[0]
}
