import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import type { ChangedFile } from "../../support/seams"
import type { Repo } from "../../support/git-fixture"

/** Bytes git treats as binary: they contain a NUL. */
export const binaryBytes = (size: number, seed = 1) => {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + seed) % 256
  bytes[0] = 0
  return bytes
}

/** A tiny file with a PNG signature; the plugin only cares that it's named like an image. */
export const pngBytes = (seed = 1) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, seed, seed])

/** `git status --porcelain` lines, untrimmed so an unstaged-only entry keeps its leading space. */
export const statusLines = (directory: string) =>
  execFileSync("git", ["-C", directory, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)

export const lines = (count: number, prefix = "line") =>
  Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n"

export const byPath = (files: ChangedFile[]) => Object.fromEntries(files.map((file) => [file.path, file]))

/** A Git LFS pointer for `content`, and the object's path in the repository's local LFS store. */
export const lfsPointer = (content: Uint8Array | string) => {
  const oid = createHash("sha256").update(content).digest("hex")
  const size = typeof content === "string" ? Buffer.byteLength(content) : content.length
  return { oid, size, text: `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${size}\n` }
}

/**
 * Marks `pattern` as stored with Git LFS without git-lfs installed: the attribute is set and the LFS store exists, but
 * no filter runs, so files hold whatever pointer text a test writes.
 */
export const fakeLfs = (repo: Repo, pattern: string) => {
  repo.write(".gitattributes", `${pattern} filter=lfs diff=lfs merge=lfs -text\n`)
  mkdirSync(repo.path(".git/lfs/objects"), { recursive: true })
}

/** Puts `content` in the repository's local LFS store, as a download would. */
export const storeLfsObject = (repo: Repo, content: Uint8Array | string) => {
  const { oid } = lfsPointer(content)
  const folder = repo.path(join(".git/lfs/objects", oid.slice(0, 2), oid.slice(2, 4)))
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, oid), content)
}

/** Points the repository at a hooks folder holding one executable `name` hook with `script` as its body. */
export const installHook = (repo: Repo, name: string, script: string) => {
  const folder = repo.path(".git/test-hooks")
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`)
  chmodSync(join(folder, name), 0o755)
  repo.git("config", "core.hooksPath", folder)
}

/** Commits on `branch` that touch `file` differently from `main`, then returns to `main` with a conflicting merge. */
export const startConflict = (repo: Repo, file = "README.md") => {
  repo.git("switch", "-q", "-c", "topic")
  repo.commit("Topic edit", { [file]: "topic\n" })
  repo.git("switch", "-q", "main")
  repo.commit("Main edit", { [file]: "main\n" })
  try {
    repo.git("merge", "-q", "topic")
  } catch {
    // The conflict is the point.
  }
}
