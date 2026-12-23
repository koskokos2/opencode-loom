import { putLru } from "../lru"
import { prKey } from "../pr-queue"

type Pr = { id?: string; repo: string; number: number; headSha: string }
type Commit = { number: number; headSha: string }

// The commit each PR was at when the panel first read it, by PR id.
const read = new Map<string, string>()
// How loading each full diff went, by PR number and last commit, which survive a rename of the repository.
const diffs = new Map<string, "failed" | "shown">()
const readKey = (pr: Pr) => pr.id || prKey(pr)
const diffKey = (pr: Commit) => `${pr.number}@${pr.headSha}`

/** Reading a PR counts for the commits it had then. Later ones count once their diff is on screen. */
export function readRevision(pr: Pr) {
  if (pr.headSha) putLru(read, readKey(pr), read.get(readKey(pr)) ?? pr.headSha, 200)
}

/** How showing all of a PR's changes up to `headSha` went. One that was on screen stays looked at. */
export function markDiff(pr: Commit, state: "loading" | "failed" | "shown") {
  const key = diffKey(pr)
  const next = diffs.get(key) === "shown" ? "shown" : state
  if (next === "loading") diffs.delete(key)
  else putLru(diffs, key, next, 500)
}

/** Whether the PR's latest commits were looked at in this window, or couldn't be because their diff didn't load. */
export function reviewState(pr: Pr): "reviewed" | "unseen" | "failed" {
  if (!pr.headSha) return "unseen"
  const diff = diffs.get(diffKey(pr))
  if (diff === "shown" || read.get(readKey(pr)) === pr.headSha) return "reviewed"
  return diff ?? "unseen"
}
