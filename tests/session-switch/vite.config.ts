// Serves the session-switch suite against the fixture from make-fixture.ts.
// Usage: SWITCH_FIXTURE=<dir> bunx vite --config tests/session-switch/vite.config.ts
import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { defineConfig, type Plugin } from "vite"
import solid from "vite-plugin-solid"
import { branchCommits, fileDiff, listChanges, rangeFiles, stage, unstage } from "../../src/changes"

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

const rpc: Plugin = {
  name: "switch-rpc",
  configureServer(server) {
    server.middlewares.use("/folders", (_req, res) => {
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ folders, pr, viewed: initiallyViewed }))
    })
    server.middlewares.use("/rpc", async (req, res) => {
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
      if (method === "testResetViewed") {
        viewed = new Set(initiallyViewed)
        return reply({ ok: true })
      }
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
    })
  },
}

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  plugins: [solid(), rpc],
  server: { port: Number(process.env.SWITCH_PORT ?? 5198), strictPort: true, fs: { allow: ["../.."] } },
})
