// Serves the Changes panel against a real repository, with a stand-in host, for profiling.
// Usage: BENCH_REPO=<dir> [BENCH_LIST_LIMIT=<n>] bunx vite --config bench/panel/vite.config.ts
import { defineConfig, type Plugin } from "vite"
import solid from "vite-plugin-solid"
import { branchCommits, rangeFiles } from "../../src/git/commits"
import { fileDiff } from "../../src/git/file-diff"
import { listChanges } from "../../src/git/working-copy"

// Connect middleware and timers ignore a callback's promise; this runs the async work on its own, as before.
const detached =
  <A extends unknown[]>(run: (...args: A) => Promise<unknown>) =>
  (...args: A): void =>
    void run(...args)

const repo = process.env.BENCH_REPO
if (!repo) throw new Error("Set BENCH_REPO to a repository directory (see bench/make-repo.ts)")

// BENCH_LIST_LIMIT simulates the server's listing limit being reached, without a repository that large.
const listLimit = Number(process.env.BENCH_LIST_LIMIT ?? Infinity)
const limitList = <T extends { files: unknown[] }>(result: T) =>
  result.files.length > listLimit ? { ...result, files: result.files.slice(0, listLimit), truncated: true } : result

const rpc: Plugin = {
  name: "bench-rpc",
  configureServer(server) {
    server.middlewares.use(
      "/rpc",
      detached(async (req, res) => {
        const method = req.url?.slice(1) ?? ""
        let body = ""
        for await (const chunk of req) body += chunk
        const input = { ...(body ? JSON.parse(body) : {}), directory: repo }
        const started = performance.now()
        try {
          const result =
            method === "gitChanges"
              ? limitList(await listChanges(repo, undefined, input.since))
              : method === "gitFileDiff"
                ? await fileDiff(input)
                : method === "gitCommits"
                  ? await branchCommits(repo)
                  : method === "gitRangeFiles"
                    ? await rangeFiles(repo, input.from, input.to)
                    : method === "gitPrViewed"
                      ? { files: {} }
                      : { ok: true, output: "" }
          const json = JSON.stringify(result)
          res.setHeader("content-type", "application/json")
          res.setHeader("x-server-ms", (performance.now() - started).toFixed(1))
          res.end(json)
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
  server: { port: Number(process.env.BENCH_PORT ?? 5199), strictPort: true, fs: { allow: ["../.."] } },
})
