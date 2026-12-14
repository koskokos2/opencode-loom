import { putLru } from "./lru"
import { prKey } from "./pr-queue"

export const STALE_REVIEW = "The pull request changed. Review the latest changes before submitting."
const inspected = new Map<string, string>()
type Revision = { repo: string; number: number; headSha: string }

export function rememberRevision(pr: Revision, viewed = false) {
  const key = prKey(pr)
  if (pr.headSha && (viewed || !inspected.has(key))) putLru(inspected, key, pr.headSha, 200)
}

export const reviewRevision = (pr: Revision) => inspected.get(prKey(pr)) ?? pr.headSha
