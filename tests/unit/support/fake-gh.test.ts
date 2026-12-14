import { afterEach, expect, test } from "bun:test"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { fakeGh, ghCalls, graphqlQuery, resetGh } from "../../support/fake-gh"
import { tempDir } from "../../support/git-fixture"

afterEach(resetGh)

// Bun's synchronous child processes can inherit the pre-preload environment on macOS.
const env = { ...process.env }

test("answers with the first rule whose patterns all match, and records the call", () => {
  fakeGh([
    { args: ["api", "graphql", "/query=.*viewer/"], json: { data: { viewer: { login: "octo" } } } },
    { args: ["api"], stdout: "fallback" },
  ])
  const out = execFileSync("gh", ["api", "graphql", "-f", "query=query { viewer { login } }"], {
    encoding: "utf8",
    env,
  })
  expect(JSON.parse(out)).toEqual({ data: { viewer: { login: "octo" } } })
  expect(execFileSync("gh", ["api", "repos/x"], { encoding: "utf8", env })).toBe("fallback")
  expect(ghCalls().map((call) => call.args[0])).toEqual(["api", "api"])
  expect(graphqlQuery(ghCalls()[0])).toBe("query { viewer { login } }")
})

test("fails a call no rule matches, with the exit code and stderr a rule gives", () => {
  fakeGh([{ args: ["auth", "status"], stderr: "not logged in", code: 4 }])
  const refused = spawnSync("gh", ["auth", "status"], { encoding: "utf8", env })
  expect([refused.status, refused.stderr]).toEqual([4, "not logged in"])
  const unknown = spawnSync("gh", ["pr", "list"], { encoding: "utf8", env })
  expect(unknown.status).toBe(1)
  expect(unknown.stderr).toContain("no rule for: gh pr list")
})

test("answers at once when stdin is left open, as the plugin starts it", async () => {
  fakeGh([{ args: ["api"], stdout: "ok" }])
  const child = spawn("gh", ["api", "user"], { stdio: ["pipe", "pipe", "pipe"] })
  let stdout = ""
  child.stdout.on("data", (chunk) => (stdout += chunk))
  const code = await new Promise((resolve) => child.on("exit", resolve))
  expect([code, stdout]).toEqual([0, "ok"])
})

test("records what an --input file and --input - held", () => {
  const file = join(tempDir("gh-input"), "body.json")
  writeFileSync(file, '{"body":"from file"}')
  fakeGh([{ args: ["api"], stdout: "{}" }])
  execFileSync("gh", ["api", "x", "--input", file], { env })
  execFileSync("gh", ["api", "x", "--input", "-"], { input: "from stdin", env })
  expect(ghCalls().map(({ input, stdin }) => ({ input, stdin }))).toEqual([
    { input: '{"body":"from file"}', stdin: "" },
    { input: undefined, stdin: "from stdin" },
  ])
})
