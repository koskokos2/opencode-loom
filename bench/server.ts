// Times the git side of the Changes panel against a repository (see make-repo.ts).
// Usage: bun bench/server.ts <dir> [runs]
import { fileDiff } from "../src/git/file-diff"
import { listChanges } from "../src/git/working-copy"

const dir = process.argv[2]
const runs = Number(process.argv[3] ?? 5)
if (!dir) throw new Error("usage: bun bench/server.ts <dir> [runs]")

const time = async <T>(label: string, fn: () => Promise<T>) => {
  const samples: number[] = []
  let result!: T
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    result = await fn()
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)]
  console.log(`${label.padEnd(34)} median ${median.toFixed(1).padStart(8)} ms   min ${samples[0].toFixed(1)} ms`)
  return result
}

const changes = await time("listChanges", () => listChanges(dir))
const json = JSON.stringify(changes)
console.log(
  `files ${changes.files.length}  truncated ${changes.truncated}  payload ${(json.length / 1024).toFixed(0)} KiB`,
)
await time("JSON.parse(payload)", async () => JSON.parse(json))

const modified = changes.files.find((file) => file.unstaged === "M")!
const untracked = changes.files.find((file) => file.unstaged === "?")!
await time("fileDiff modified", () =>
  fileDiff({ directory: dir, path: modified.path, mode: "unstaged", untracked: false }),
)
await time("fileDiff untracked", () =>
  fileDiff({ directory: dir, path: untracked.path, mode: "unstaged", untracked: true }),
)
const sample = changes.files.slice(0, 40)
await time("fileDiff x40 (concurrency 4)", async () => {
  let next = 0
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < sample.length) {
        const file = sample[next++]
        await fileDiff({ directory: dir, path: file.path, mode: "all", untracked: file.unstaged === "?" })
      }
    }),
  )
})
