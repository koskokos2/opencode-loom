// Times the diff pipeline the panel runs on one file's patch.
// Usage: bun bench/diff.ts <repo> <path> [context]   (context defaults to the panel's full-context diff)
import { execFileSync } from "node:child_process"
import { blocksOf, scopesOf } from "../src/diff/blocks"
import { blendedPairsOf, inlineDiffsOf } from "../src/diff/inline"
import { movedBlocksOf } from "../src/diff/moved"
import { parsePatch, splitRowsOf } from "../src/diff/parse"

const [repo, path, context = "-U100000"] = process.argv.slice(2)
if (!repo || !path) throw new Error("usage: bun bench/diff.ts <repo> <path> [context]")
const patch = execFileSync("git", ["-C", repo, "diff", "--no-color", context, "--", path], {
  maxBuffer: 1 << 30,
}).toString()

const time = <T>(label: string, fn: () => T) => {
  const samples: number[] = []
  let result!: T
  for (let i = 0; i < 5; i++) {
    const start = performance.now()
    result = fn()
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  console.log(`${label.padEnd(16)} ${samples[2].toFixed(1).padStart(8)} ms`)
  return result
}

console.log(`patch ${(patch.length / 1024).toFixed(0)} KiB`)
const lines = time("parsePatch", () => parsePatch(patch))
console.log(`lines ${lines.length}`)
time("blocksOf", () => blocksOf(lines))
time("scopesOf", () => scopesOf(lines))
time("inlineDiffsOf", () => inlineDiffsOf(lines))
const moved = time("movedBlocksOf", () => movedBlocksOf(lines))
time("blendedPairsOf", () => blendedPairsOf(lines, moved))
time("splitRowsOf", () => splitRowsOf(lines, 0, lines.length))
