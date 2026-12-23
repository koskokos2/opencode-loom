import { createHash } from "node:crypto"
import type { CommitResult } from "../rpc/git-types"
import { commitChanges } from "./commits"
import { COMMIT_TIMEOUT_MS, fail, git, nameSome } from "./git-command"
import { defaultBranchPush } from "./push-target"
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
  return { branch, head, tree, remote, destination, urls, token }
}

const unpushed = (reason: string): CommitResult => ({
  ok: false,
  committed: true,
  pushed: false,
  output: `error: Committed but not pushed: ${reason}`,
})

/** Names what the commit holds beyond, or without, the approved changes. */
async function difference(directory: string, tree: string, commit: string) {
  const output = await git(directory, ["diff-tree", "-r", "-z", "--name-only", tree, commit])
  const files = output.stdout.split("\0").filter(Boolean)
  return files.length ? nameSome(files) : "files"
}

/**
 * Commits the staged snapshot `token` stands for and pushes that commit. It's an ordinary commit in the checkout, so
 * hooks, signing and config see the branch as they would from a terminal. Hooks or other programs can change what git
 * commits, so only a commit holding exactly the snapshot is pushed; any other stays local for the user to review.
 */
export async function shipSnapshot(
  directory: string,
  message: string,
  token: string,
  timeout = COMMIT_TIMEOUT_MS,
): Promise<CommitResult> {
  if (!message.trim()) return { ok: false, committed: false, pushed: false, output: "Commit message is required" }
  const point = await shippingSnapshot(directory)
  if (point?.token !== token)
    return {
      ok: false,
      committed: false,
      pushed: false,
      changed: true,
      output: "Changes detected while drafting. Review changes or start again. Nothing was committed or pushed.",
    }
  const refused = await defaultBranchPush(directory, "Nothing was committed or pushed")
  if (refused) return { ok: false, committed: false, pushed: false, output: refused }
  const { head, tree, remote, destination } = point
  const made = await commitChanges(directory, message, false, timeout)
  if (!made.committed) return made
  const after = await shippingSnapshot(directory)
  const sha = after?.head ?? "HEAD"
  const commit = await git(directory, ["rev-parse", `${sha}^{tree}`, `${sha}^@`])
  const [committed, ...parents] = commit.stdout.trim().split("\n")
  if (commit.code === 0 && parents.join() === head && committed !== tree)
    return unpushed(
      `a hook or another program changed ${await difference(directory, tree, sha)} during the commit. Review the commit, then push it.`,
    )
  const route = (["branch", "remote", "destination", "urls"] as const).every((key) => after?.[key] === point[key])
  if (commit.code !== 0 || parents.join() !== head || !route)
    return unpushed("the branch or its push destination changed during the commit. Check them, then push.")
  const push = await git(
    directory,
    ["push", "--no-follow-tags", "--", remote, `${sha}:${destination}`],
    undefined,
    timeout,
  )
  return {
    ok: push.code === 0,
    committed: true,
    pushed: push.code === 0,
    output: push.code ? fail(push, "git push failed", "The push").output : "",
  }
}
