import { afterAll } from "bun:test"
import { delimiter, join } from "node:path"
import "./ui"
import { cleanupWorkspace, tempDir } from "./workspace"

afterAll(cleanupWorkspace)

// The plugin copies `process.env` into the environment of every `git` and `gh` it runs when its modules load, so the
// fake `gh` has to be first on PATH, and its state directory known, before any test imports them.
if (!process.env.LOOM_FAKE_GH_DIR) {
  process.env.LOOM_FAKE_GH_DIR = tempDir("fake-gh")
  process.env.PATH = `${join(import.meta.dir, "bin")}${delimiter}${process.env.PATH ?? ""}`
}
// Commits made by fixtures and by the plugin need an identity, whatever the machine's git config says.
process.env.GIT_AUTHOR_NAME ??= "Test"
process.env.GIT_AUTHOR_EMAIL ??= "test@example.invalid"
process.env.GIT_COMMITTER_NAME ??= "Test"
process.env.GIT_COMMITTER_EMAIL ??= "test@example.invalid"
// Tests never reach the network: GitHub goes through the fake `gh`, and anything else that tries fails loudly.
const realFetch = globalThis.fetch
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"])
globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (!loopback.has(url.hostname)) return Promise.reject(new Error(`Tests may not fetch ${url.href}`))
    return realFetch(input, init)
  },
  { preconnect: realFetch.preconnect },
)
// Keep the user's global and system git config (signing, hooks, aliases) out of every repository a test makes.
process.env.GIT_CONFIG_GLOBAL = join(import.meta.dir, "gitconfig")
process.env.GIT_CONFIG_NOSYSTEM = "1"
