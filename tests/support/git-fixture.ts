import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

// Every fixture lives under one directory per test process, removed when the process exits.
let root: string | undefined
const fixtureRoot = () => {
  if (!root) {
    root = mkdtempSync(join(tmpdir(), "loom-test-"))
    const created = root
    process.on("exit", () => rmSync(created, { recursive: true, force: true }))
  }
  return root
}

/** A new empty directory for this test process. */
export const tempDir = (name = "dir") => mkdtempSync(join(fixtureRoot(), `${name}-`))

/** Runs git in `directory` and returns its trimmed stdout; throws with git's stderr when it fails. */
export const git = (directory: string, ...args: string[]) =>
  execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", stdio: "pipe", maxBuffer: 1 << 28 }).trim()

export type Repo = ReturnType<typeof repoAt>

function repoAt(directory: string) {
  const path = (file: string) => join(directory, file)
  const repo = {
    dir: directory,
    git: (...args: string[]) => git(directory, ...args),
    path,
    write(file: string, text: string | Uint8Array) {
      mkdirSync(dirname(path(file)), { recursive: true })
      writeFileSync(path(file), text)
      return repo
    },
    read: (file: string) => readFileSync(path(file), "utf8"),
    remove(file: string) {
      rmSync(path(file), { recursive: true, force: true })
      return repo
    },
    /** Writes `files`, stages everything and commits; returns the new commit. */
    commit(message: string, files: Record<string, string> = {}) {
      for (const [file, text] of Object.entries(files)) repo.write(file, text)
      git(directory, "add", "-A")
      git(directory, "commit", "-q", "--allow-empty", "-m", message)
      return git(directory, "rev-parse", "HEAD")
    },
    head: () => git(directory, "rev-parse", "HEAD"),
    branch: () => git(directory, "branch", "--show-current"),
  }
  return repo
}

/**
 * A repository on `main` with one commit holding `files` (a README when none are given). `format: "sha256"` makes a
 * SHA-256 repository.
 */
export function createRepo(
  options: { files?: Record<string, string>; format?: "sha1" | "sha256"; name?: string } = {},
) {
  const directory = tempDir(options.name ?? "repo")
  git(directory, "init", "-q", "-b", "main", `--object-format=${options.format ?? "sha1"}`)
  const repo = repoAt(directory)
  repo.commit("Initial", options.files ?? { "README.md": "# Fixture\n" })
  return repo
}

/** Opens an existing checkout, such as a clone or a linked worktree, with the same helpers. */
export const openRepo = (directory: string) => repoAt(directory)

/**
 * A bare `origin` with `main` pushed from a first clone, and a second clone that works as the user's checkout. Use
 * `upstream` to push new commits the checkout hasn't fetched yet.
 */
export function createRemotePair(files?: Record<string, string>) {
  const remote = tempDir("origin") + "/origin.git"
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], { stdio: "pipe" })
  const upstream = createRepo({ files, name: "upstream" })
  upstream.git("remote", "add", "origin", remote)
  upstream.git("push", "-q", "-u", "origin", "main")
  const clonePath = join(tempDir("clone"), "checkout")
  execFileSync("git", ["clone", "-q", remote, clonePath], { stdio: "pipe" })
  return { remote, upstream, local: repoAt(clonePath) }
}
