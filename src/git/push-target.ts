import { githubRepo, reviewBranchName } from "../github/repos"
import { git } from "./git-command"

const PUSHES_UPSTREAM = ["", "simple", "upstream", "tracking"]

const reader = (directory: string) => async (args: string[]) => {
  const output = await git(directory, args)
  return output.code === 0 ? output.stdout.trim() : ""
}

/** The branch the checked-out one tracks, and the settings that decide where git pushes it. */
export async function pushConfig(directory: string) {
  const read = reader(directory)
  const branch = await read(["branch", "--show-current"])
  if (!branch) return undefined
  const [remote, merge, own, shared, mode] = await Promise.all(
    [`branch.${branch}.remote`, `branch.${branch}.merge`, `branch.${branch}.pushRemote`, "remote.pushDefault"]
      .concat("push.default")
      .map((key) => read(["config", "--get", key])),
  )
  if (!remote || remote === "." || !merge.startsWith("refs/heads/")) return undefined
  return { branch, remote, target: merge.slice("refs/heads/".length), pushRemote: own || shared || remote, mode }
}

/**
 * Why Loom won't push: the branch tracks the remote's default branch under another name, as one made from `origin/main`
 * does, so its commits would land there. Undefined when the push may go ahead.
 */
export async function defaultBranchPush(directory: string, nothing = "Nothing was pushed") {
  const config = await pushConfig(directory)
  if (!config || config.target === config.branch) return undefined
  const { branch, remote, target, pushRemote, mode } = config
  if (pushRemote !== remote || !PUSHES_UPSTREAM.includes(mode)) return undefined
  const read = reader(directory)
  const [url, refspec] = await Promise.all([
    read(["remote", "get-url", "--", remote]),
    read(["config", "--get", `remote.${remote}.push`]),
  ])
  // `gh pr checkout` tracks a fork by URL when it isn't a remote. Its pull request can come from its default branch.
  if (!url || refspec) return undefined
  // The host can be an SSH alias from the user's own config, so only the path counts.
  const owner = githubRepo(url)?.split("/")[0] ?? /[:/]([^/:\s]+)\/[^/\s]+\/?$/.exec(url)?.[1]
  if (owner && branch.toLowerCase() === reviewBranchName(target, owner).toLowerCase()) return undefined
  // The default branch git has recorded can be missing or out of date.
  const head = await read(["ls-remote", "--symref", "--", remote, "HEAD"])
  if (/^ref: refs\/heads\/(.+)\tHEAD$/m.exec(head)?.[1] !== target) return undefined
  const [recorded, existing] = await Promise.all([
    read(["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]),
    read(["show-ref", "--verify", `refs/heads/${target}`]),
  ])
  const renamed = ["main", "master"].includes(branch) || recorded === `refs/remotes/${remote}/${branch}`
  const advice = !renamed
    ? `Publish it under its own name first, with "git push -u ${remote} ${branch}".`
    : existing
      ? `If ${branch} is the default branch's old name, switch to ${target}, merge ${branch} into it and push from there.`
      : `If ${branch} is the default branch's old name, rename yours too, with "git branch -m ${branch} ${target}", then push again.`
  return `error: ${nothing}: ${branch} tracks ${remote}/${target}, the default branch. ${advice}`
}
