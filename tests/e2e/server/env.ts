// Imported first by the Vite config, before the plugin's modules load: they copy `process.env` into the environment of
// every `git` and `gh` they run, so the fake `gh` and the isolated git config have to be in place by then.
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"

const support = fileURLToPath(new URL("../../support/", import.meta.url))

if (!process.env.LOOM_FAKE_GH_DIR) {
  process.env.LOOM_FAKE_GH_DIR = mkdtempSync(join(tmpdir(), "loom-e2e-gh-"))
  process.env.PATH = `${join(support, "bin")}${delimiter}${process.env.PATH ?? ""}`
}
process.env.GIT_AUTHOR_NAME = "Test"
process.env.GIT_AUTHOR_EMAIL = "test@example.invalid"
process.env.GIT_COMMITTER_NAME = "Test"
process.env.GIT_COMMITTER_EMAIL = "test@example.invalid"
process.env.GIT_CONFIG_GLOBAL = join(support, "gitconfig")
process.env.GIT_CONFIG_NOSYSTEM = "1"
process.env.GIT_TERMINAL_PROMPT = "0"
