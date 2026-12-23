/** Two short waits: the other fetch has usually finished by then, and a lock file left by a crash is reported soon. */
const RETRY_MS = [250, 1_000]

// Only refs that a fetch writes. Other reasons, such as a branch whose name is now a folder, stay until someone acts.
const REF = "refs/(?:remotes|tags)/"
const LOST = "is at \\w+ but expected \\w+|reference is missing but expected \\w+|reference already exists"
const CLASH = new RegExp(
  [
    `cannot lock ref '${REF}[^']*': (?:${LOST})`,
    `fetching ref ${REF}\\S+ failed: (?:incorrect old value provided|reference already exists)`,
    `Unable to create '[^']*/(?:${REF}[^']*|packed-refs|shallow)\\.lock': File exists`,
  ].join("|"),
)

/**
 * Runs `task` again when it failed only because another fetch in the repository, such as a background one, was updating
 * the same refs. A fetch updates refs last, and a pull or checkout stops there before it changes anything else.
 */
export async function retryRefClash<T extends { output: string }>(
  task: () => Promise<T>,
  failed: (result: T) => boolean,
  onRetry?: () => void,
) {
  for (const wait of RETRY_MS) {
    const result = await task()
    if (!failed(result) || !CLASH.test(result.output)) return result
    onRetry?.()
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
  return task()
}
