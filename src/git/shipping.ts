import { createHash } from "node:crypto"
import { mkdtemp, open, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CommitResult } from "../rpc/git-types"
import { ENV, fail, git, topLevel } from "./git-command"
import { operationInProgress } from "./working-copy"

// The client only gets a fingerprint. Never accept ref names or a push destination from the draft response.
export async function shippingSnapshot(directory: string) {
  if (await operationInProgress(directory)) return
  const read = async (...args: string[]) => {
    const result = await git(directory, args)
    return result.code === 0 ? result.stdout.trim() : ""
  }
  const [branch, head, tree] = await Promise.all([
    read("symbolic-ref", "-q", "HEAD"),
    read("rev-parse", "--verify", "HEAD"),
    read("write-tree"),
  ])
  if (!branch.startsWith("refs/heads/") || !head || !tree) return
  const name = branch.slice(11)
  const config = (key: string) => read("config", "--get", key)
  const [remote, target, override, defaultRemote, mode, status] = await Promise.all([
    config(`branch.${name}.remote`),
    config(`branch.${name}.merge`),
    config(`branch.${name}.pushRemote`),
    config("remote.pushDefault"),
    config("push.default"),
    read("status", "--porcelain=v2", "--branch", "--untracked-files=no"),
  ])
  if (
    !remote ||
    remote === "." ||
    remote.startsWith("-") ||
    !target.startsWith("refs/heads/") ||
    (override || defaultRemote || remote) !== remote ||
    !["", "simple", "upstream", "current"].includes(mode) ||
    !status.includes(`# branch.oid ${head}\n`) ||
    !status.includes(`# branch.head ${name}\n`)
  )
    return
  const destination = mode === "current" ? branch : target
  const [custom, mirror, urls] = await Promise.all([
    config(`remote.${remote}.push`),
    config(`remote.${remote}.mirror`),
    read("remote", "get-url", "--push", "--all", remote),
  ])
  if (custom || mirror === "true" || !urls || urls.includes("\n")) return
  const token = createHash("sha256")
    .update(JSON.stringify([directory, branch, head, tree, remote, destination, urls]))
    .digest("hex")
  return { branch, head, tree, remote, destination, token }
}

const stopped = (output: string): CommitResult => ({ ok: false, committed: false, pushed: false, output })
const changed = (): CommitResult => ({
  ...stopped("Changes detected while drafting. Review changes or start again. Nothing was committed or pushed."),
  changed: true,
})

export async function shipSnapshot(directory: string, message: string, token: string): Promise<CommitResult> {
  if (!message.trim()) return stopped("Commit message is required")
  const point = await shippingSnapshot(directory)
  if (!point || point.token !== token) return changed()
  const { branch, head, tree, remote, destination } = point
  const root = await topLevel(directory)
  const common = await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  const index = await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"])
  if (common.code || index.code) return changed()
  // Run normal commit hooks and signing against a private HEAD and index. Only publish the
  // resulting object once both the original checkout and the hook output have been verified.
  const dir = await mkdtemp(join(tmpdir(), "loom-ship-"))
  let sha: string
  try {
    await writeFile(join(dir, "HEAD"), `${head}\n`)
    const env = {
      ...ENV,
      GIT_DIR: dir,
      GIT_COMMON_DIR: common.stdout.trim(),
      GIT_INDEX_FILE: join(dir, "index"),
      GIT_WORK_TREE: root,
    }
    const isolated = (...args: string[]) => git(root, args, undefined, undefined, env)
    const prepared = await isolated("read-tree", tree)
    if (prepared.code) return stopped(fail(prepared, "Could not prepare the staged snapshot").output)
    const commit = await isolated("commit", "-m", message.trim())
    if (commit.code) return stopped(fail(commit, "git commit failed").output)
    const info = await isolated("log", "-1", "--format=%H %T %P")
    const [id, actual, parent, extra] = info.stdout.trim().split(" ")
    if (info.code || !id || actual !== tree || parent !== head || extra) return changed()
    sha = id
    if ((await shippingSnapshot(directory))?.token !== token) return changed()
    // Respect Git's index lock: no checkout or staging operation may cross the final check.
    const path = `${index.stdout.trim()}.lock`
    const lock = await open(path, "wx").catch(() => undefined)
    if (!lock) return changed()
    try {
      const current = await git(root, ["symbolic-ref", "-q", "HEAD"])
      if (current.stdout.trim() !== branch || (await git(root, ["diff", "--cached", "--quiet", tree, "--"])).code)
        return changed()
      const updated = await git(root, ["update-ref", "-m", `commit: ${message.split("\n")[0]}`, branch, sha, head])
      if (updated.code) return stopped(fail(updated, "The branch moved; nothing was pushed.").output)
    } finally {
      await lock.close()
      await rm(path, { force: true })
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
  const push = await git(root, ["push", "--no-follow-tags", "--", remote, `${sha}:${destination}`])
  return {
    ok: push.code === 0,
    committed: true,
    pushed: push.code === 0,
    output: push.code ? fail(push, "git push failed").output : "",
  }
}
