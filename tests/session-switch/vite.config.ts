// Serves the session-switch suite against the fixture from make-fixture.ts.
// Usage: SWITCH_FIXTURE=<dir> bunx vite --config tests/session-switch/vite.config.ts
import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { defineConfig, type Plugin } from "vite"
import solid from "vite-plugin-solid"
import { fileDiff } from "../../src/git/file-diff"
import { branchCommits, rangeFiles } from "../../src/git/commits"
import { listChanges, stage, unstage } from "../../src/git/working-copy"

// Connect middleware and timers ignore a callback's promise; this runs the async work on its own, as before.
const detached =
  <A extends unknown[]>(run: (...args: A) => Promise<unknown>) =>
  (...args: A): void =>
    void run(...args)

const fixture = process.env.SWITCH_FIXTURE
if (!fixture) throw new Error("Set SWITCH_FIXTURE to the directory make-fixture.ts built")
const folders = { main: join(fixture, "repo"), other: join(fixture, "repo-b"), pr: join(fixture, "repo-pr") }
const { pr, viewed: initiallyViewed } = JSON.parse(readFileSync(join(fixture, "fixture.json"), "utf8")) as {
  pr: { head: string; base: string }
  viewed: string[]
}
// GitHub's viewed marks for the pull request; answering takes about as long as GitHub does.
const VIEWED_MS = Number(process.env.SWITCH_VIEWED_MS ?? 700)
let viewed = new Set(initiallyViewed)
// Both sort first in the list, ahead of anything a scenario scrolls to: one has working-copy changes, the other is
// only in the branch's commits.
const AGENT_EDIT_FILE = "src/area-0/module-00.ts"
const AGENT_COMMIT_FILE = "src/area-1/module-01.ts"
const AGENT_NEW_FILE = "src/area-0/agent-new.ts"
const agentUndo: (() => unknown)[] = []
const gitIn = (dir: string, ...argv: string[]) => execFileSync("git", ["-C", dir, ...argv], { stdio: "pipe" })
const gitOut = (dir: string, argv: string[], env?: Record<string, string>, input?: string) =>
  execFileSync("git", ["-C", dir, ...argv], {
    stdio: "pipe",
    maxBuffer: 1 << 28,
    ...(env ? { env: { ...process.env, ...env } } : {}),
    ...(input !== undefined ? { input } : {}),
  })
    .toString()
    .trim()

// The pull requests PR tabs show, by lower-case `owner/repo#number`. The worktrees share one object store, so every
// folder can read every head. Two repos have a #4521, and `example/other` has no clone, so its tab shows GitHub's diff.
const prBase = gitOut(folders.main, ["rev-parse", "main"])
const prs: Record<string, { head: string }> = {
  "example/service#4521": { head: pr.head },
  "example/service#77": { head: gitOut(folders.main, ["rev-parse", "feature-b"]) },
  "example/other#4521": { head: gitOut(folders.main, ["rev-parse", "feature"]) },
}
const prOf = (input: { repo?: string; number?: number }): { head: string } | undefined =>
  prs[`${input.repo ?? ""}#${input.number}`.toLowerCase()]

type DiffFile = { path: string; status: "A" | "M" | "D"; patch: string; adds: string[]; dels: string[] }
const diffFiles = (from: string, to: string): DiffFile[] => {
  const text = gitOut(folders.main, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U3", from, to])
  return text
    .split(/^diff --git /m)
    .slice(1)
    .map((chunk) => {
      const lines = chunk.split("\n")
      const path = lines[0].split(" b/").at(-1)!
      const hunk = lines.findIndex((line) => line.startsWith("@@"))
      const body = hunk === -1 ? [] : lines.slice(hunk)
      return {
        path,
        status: chunk.includes("\nnew file mode") ? "A" : chunk.includes("\ndeleted file mode") ? "D" : "M",
        patch: body.join("\n").trimEnd(),
        adds: body.filter((line) => line.startsWith("+")).map((line) => line.slice(1)),
        dels: body.filter((line) => line.startsWith("-")).map((line) => line.slice(1)),
      }
    })
}
// A push to a pull request: a commit on its head adding a file, made without touching any checkout.
const PUSHED_FILE = "apps/service-api/src/pushed.ts"
const pushTo = (key: string) => {
  const target = prs[key]
  const before = target.head
  const blob = gitOut(
    folders.main,
    ["hash-object", "-w", "--stdin"],
    undefined,
    "export const pushed = 'pushed line'\n",
  )
  const index = join(fixture, `push-index-${process.pid}`)
  const env = { GIT_INDEX_FILE: index }
  gitOut(folders.main, ["read-tree", before], env)
  gitOut(folders.main, ["update-index", "--add", "--cacheinfo", `100644,${blob},${PUSHED_FILE}`], env)
  const tree = gitOut(folders.main, ["write-tree"], env)
  rmSync(index, { force: true })
  target.head = gitOut(folders.main, ["commit-tree", tree, "-p", before, "-m", "pr: pushed"])
  agentUndo.push(() => (target.head = before))
  return target.head
}

const rpc: Plugin = {
  name: "switch-rpc",
  configureServer(server) {
    server.middlewares.use("/folders", (_req, res) => {
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ folders, pr, viewed: initiallyViewed }))
    })
    server.middlewares.use(
      "/rpc",
      detached(async (req, res) => {
        const method = req.url?.slice(1) ?? ""
        let body = ""
        for await (const chunk of req) body += chunk
        const input = body ? JSON.parse(body) : {}
        const reply = (result: unknown) => {
          res.setHeader("content-type", "application/json")
          res.end(JSON.stringify(result))
        }
        // The agent working while you're away: editing a file early in the list, committing one in the branch, or
        // adding a file, which changes how many files the working copy has.
        if (method === "testAgent" && input.kind === "new") {
          const file = join(folders.main, AGENT_NEW_FILE)
          writeFileSync(file, "export const added = true\n")
          agentUndo.push(() => rmSync(file, { force: true }))
          return reply({ ok: true })
        }
        // Everything in the other folder staged, so its working copy has nothing unstaged.
        if (method === "testStageAll") {
          gitIn(folders.other, "add", "-A")
          agentUndo.push(() => gitIn(folders.other, "reset", "-q"))
          return reply({ ok: true })
        }
        // The agent adding lines at the start of a file with working-copy changes.
        if (method === "testAgent" && input.kind === "insert") {
          const file = join(folders.main, input.path as string)
          const original = readFileSync(file, "utf8")
          agentUndo.push(() => writeFileSync(file, original))
          writeFileSync(file, Array.from({ length: 40 }, (_, l) => `// agent line ${l}`).join("\n") + "\n" + original)
          return reply({ ok: true })
        }
        if (method === "testAgent") {
          const file = join(folders.main, input.kind === "commit" ? AGENT_COMMIT_FILE : AGENT_EDIT_FILE)
          const original = readFileSync(file, "utf8")
          agentUndo.push(() => writeFileSync(file, original))
          writeFileSync(file, Array.from({ length: 40 }, (_, l) => `// agent line ${l}`).join("\n") + "\n" + original)
          if (input.kind === "commit") {
            gitIn(folders.main, "commit", "-q", "-m", "agent: edit", "--", AGENT_COMMIT_FILE)
            agentUndo.push(() => {
              gitIn(folders.main, "reset", "-q", "--soft", "HEAD~1")
              gitIn(folders.main, "restore", "-q", "--staged", AGENT_COMMIT_FILE)
            })
          }
          return reply({ ok: true })
        }
        // Staging changes the folder for real, so a file leaves the unstaged list; undone with the agent's edits.
        if (method === "gitStage" || method === "gitUnstage") {
          const paths = input.paths as string[]
          const result = await (method === "gitStage" ? stage : unstage)(folders.main, paths)
          agentUndo.push(() => (method === "gitStage" ? unstage : stage)(folders.main, paths))
          return reply(result)
        }
        if (method === "testAgentUndo") {
          for (const undo of agentUndo.splice(0).reverse()) await undo()
          return reply({ ok: true })
        }
        if (method === "testPrs")
          return reply({
            base: prBase,
            heads: Object.fromEntries(Object.entries(prs).map(([key, value]) => [key, value.head])),
          })
        // Every path the folder's Git changes can list: its working copy and its branch's commits.
        if (method === "testGitPaths") {
          const dir = input.directory as string
          const [working, branch] = await Promise.all([
            listChanges(dir),
            rangeFiles(dir, prBase, gitOut(dir, ["rev-parse", "HEAD"])),
          ])
          return reply({ paths: [...working.files, ...branch.files].map((file) => file.path) })
        }
        if (method === "testPush") return reply({ head: pushTo(String(input.key)) })
        // Every line each pull request adds and removes, by file, for checking what a PR tab draws.
        if (method === "testPrExpected") {
          const target = prOf(input)
          if (!target) return reply({ files: {} })
          return reply({
            files: Object.fromEntries(
              diffFiles(prBase, target.head).map((file) => [file.path, { adds: file.adds, dels: file.dels }]),
            ),
          })
        }
        // GitHub's pull request ref, already in every folder's object store.
        if (method === "gitFetchPr") {
          const target = prOf(input)
          return reply(target ? { ok: true, head: target.head } : { ok: false, reason: "error", output: "No such PR" })
        }
        if (method === "githubPrFiles") {
          const target = prOf(input)
          if (!target) return reply({ ok: false, output: "Not Found (HTTP 404)", files: [], truncated: false })
          const files = diffFiles(prBase, target.head).map((file) => ({
            path: file.path,
            status: file.status,
            added: file.adds.length,
            deleted: file.dels.length,
            patch: file.patch,
          }))
          return reply({ ok: true, output: "", headSha: target.head, files, truncated: false })
        }
        if (method === "testViewed") return reply({ viewed: [...viewed] })
        if (method === "testResetViewed") {
          viewed = new Set(initiallyViewed)
          return reply({ ok: true })
        }
        // Only the session folder's own pull request has files marked viewed.
        if (method === "githubViewedFiles" && input.repo && `${input.repo}#${input.number}` !== "example/service#4521")
          return reply({ ok: true, files: {} })
        if (method === "githubViewedFiles") {
          // GitHub lists every file of the pull request, viewed or not.
          const [listed] = await Promise.all([
            rangeFiles(folders.pr, pr.base, pr.head),
            new Promise((resolve) => setTimeout(resolve, VIEWED_MS)),
          ])
          return reply({
            ok: true,
            files: Object.fromEntries(
              listed.files.map((file) => [file.path, viewed.has(file.path) ? "VIEWED" : "UNVIEWED"]),
            ),
          })
        }
        if (method === "githubSetViewed") {
          if (input.viewed) viewed.add(input.path)
          else viewed.delete(input.path)
          return reply({ ok: true, output: "" })
        }
        try {
          if (!Object.values(folders).includes(input.directory)) throw new Error(`Unknown folder ${input.directory}`)
          const dir = input.directory as string
          const result =
            method === "gitChanges"
              ? await listChanges(dir, undefined, input.since)
              : method === "gitFileDiff"
                ? await fileDiff(input)
                : method === "gitCommits"
                  ? await branchCommits(dir, undefined, input.base, input.baseSha, input.head)
                  : method === "gitRangeFiles"
                    ? await rangeFiles(dir, input.from, input.to)
                    : method === "gitPrViewed"
                      ? { files: {} }
                      : { ok: true, output: "" }
          res.setHeader("content-type", "application/json")
          res.end(JSON.stringify(result))
        } catch (cause) {
          res.statusCode = 500
          res.end(JSON.stringify({ error: String(cause) }))
        }
      }),
    )
  },
}

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  plugins: [solid(), rpc],
  server: {
    port: Number(process.env.SWITCH_PORT ?? 5198),
    strictPort: true,
    fs: { allow: ["../.."] },
    // A server started for one run keeps the code its pages loaded: an edit or a new tsconfig mid-run would otherwise
    // reload or hot-update the pages under the running scenarios.
    ...(process.env.SWITCH_STATIC ? { hmr: false, watch: null } : {}),
  },
})
