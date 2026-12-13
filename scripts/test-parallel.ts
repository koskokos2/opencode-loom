// Runs `bun test` on each test folder in its own process, a few at a time. The integration tests spend most of their
// time waiting for git, so this finishes several times faster than one `bun test`, which runs files one by one.
// Each process gets its own fake `gh` and fixtures. Coverage needs a single run: use `bun test --coverage` for that.
// Usage: bun scripts/test-parallel.ts [--jobs N] [extra bun test arguments]
import { readdirSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join } from "node:path"

const args = process.argv.slice(2)
const jobsAt = args.indexOf("--jobs")
const jobs = jobsAt === -1 ? Math.max(2, Math.floor(availableParallelism() / 2)) : Number(args.splice(jobsAt, 2)[1])
const root = join(import.meta.dir, "..")

const integration = readdirSync(join(root, "tests/integration"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `tests/integration/${entry.name}`)
const groups = ["tests/unit", "tests/contract", ...integration]

type Result = { group: string; code: number; seconds: number; output: string }
const results: Result[] = []
const queue = [...groups]

async function worker() {
  for (let group = queue.shift(); group; group = queue.shift()) {
    const started = performance.now()
    const child = Bun.spawn(["bun", "test", ...args, `./${group}`], { cwd: root, stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    const result = { group, code, seconds: (performance.now() - started) / 1000, output: stdout + stderr }
    results.push(result)
    const summary = /(\d+) pass[\s\S]*?(\d+) fail/.exec(result.output)
    const counts = summary ? `${summary[1]} pass, ${summary[2]} fail` : "no summary"
    console.log(`${code === 0 ? "ok  " : "FAIL"} ${group} (${counts}, ${result.seconds.toFixed(1)}s)`)
  }
}

await Promise.all(Array.from({ length: Math.min(jobs, groups.length) }, worker))
const failed = results.filter((result) => result.code !== 0)
for (const result of failed) console.log(`\n===== ${result.group} =====\n${result.output}`)
process.exit(failed.length > 0 ? 1 : 0)
