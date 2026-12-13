import { afterEach, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, resetGh } from "../../support/fake-gh"
import { startPlugin, type AddedTool, type PluginHost } from "../../support/plugin-host"
import { openPrs, prExistsRule, sessionTree, settle, waitFor } from "./helpers"

afterEach(resetGh)

let calls = 0
/** Runs a tool call through the plugin's hooks, as OpenCode does: `execute.before`, then `execute.after`. */
function toolCall(host: PluginHost, event: Record<string, unknown>) {
  const id = `call_${++calls}`
  host.runHook("execute.before", { id })
  host.runHook("execute.after", { id, sessionID: "ses_a", ...event })
}
const shell = (command: string, result: Record<string, unknown>, tool = "shell") => ({
  tool,
  input: { command },
  status: "completed",
  result,
})
const offered = (host: PluginHost) => openPrs(host.events).map((offer) => [offer.repo, offer.number, offer.auto])

describe("gh pr create in a shell", () => {
  test.each(["shell", "bash"])("offers the pull request whose link the %s tool printed", async (tool) => {
    const host = await startPlugin()
    const output = "Creating pull request for feature into main in acme/web\n\nhttps://github.com/acme/web/pull/5\n"
    toolCall(host, shell("gh pr create --fill", { output }, tool))
    await waitFor(() => openPrs(host.events).length > 0)
    expect(offered(host)).toEqual([["acme/web", 5, true]])
    expect(openPrs(host.events)[0].sessionID).toBe("ses_a")
    expect(ghCalls()).toEqual([])
  })

  test("reads the text parts of the result and offers the last link", async () => {
    const host = await startPlugin()
    const content = [
      { type: "text", text: "Base: https://github.com/acme/web/pull/1" },
      { type: "image" },
      { type: "text", text: "Created https://github.com/acme/web/pull/6" },
    ]
    toolCall(host, shell("cd web && gh  pr  new --title x", { content }))
    await waitFor(() => openPrs(host.events).length > 0)
    expect(offered(host)).toEqual([["acme/web", 6, true]])
  })

  test("offers the existing pull request a refused duplicate names", async () => {
    const host = await startPlugin()
    toolCall(host, {
      tool: "shell",
      input: { command: "gh pr create --fill" },
      status: "error",
      error: {
        message:
          'a pull request for branch "feature" into branch "main" already exists:\nhttps://github.com/acme/web/pull/4',
      },
    })
    await waitFor(() => openPrs(host.events).length > 0)
    expect(offered(host)).toEqual([["acme/web", 4, true]])
  })

  test("a failed call without a link offers and watches for nothing", async () => {
    const sessions = sessionTree({ ses_a: null })
    const host = await startPlugin({ session: sessions })
    toolCall(host, {
      tool: "shell",
      input: { command: "gh pr create --fill" },
      status: "error",
      error: { message: "could not find any commits between origin/main and feature" },
    })
    await settle()
    expect(openPrs(host.events)).toEqual([])
    expect(sessions.asked).toEqual([])
  })

  test.each([
    ["another gh command", "gh pr view 5"],
    ["a command that only mentions creating", "echo 'run gh pr creates later'"],
  ])("ignores %s", async (_, command) => {
    const host = await startPlugin()
    toolCall(host, shell(command, { output: "https://github.com/acme/web/pull/5" }))
    await settle()
    expect(openPrs(host.events)).toEqual([])
  })

  test("ignores a shell call without a command string", async () => {
    const host = await startPlugin()
    toolCall(host, { tool: "shell", input: { command: ["gh", "pr", "create"] }, status: "completed", result: {} })
    toolCall(host, { tool: "bash", status: "completed", result: { output: "https://github.com/acme/web/pull/5" } })
    await settle()
    expect(openPrs(host.events)).toEqual([])
  })
})

describe("offers already made", () => {
  test("noticing a pull request the session already has doesn't offer it again", async () => {
    const host = await startPlugin()
    const output = "https://github.com/acme/web/pull/5"
    toolCall(host, shell("gh pr create --fill", { output }))
    await waitFor(() => openPrs(host.events).length === 1)
    toolCall(host, shell("gh pr create --fill", { output: output.replace("acme/web", "ACME/web") }))
    await settle()
    expect(openPrs(host.events)).toHaveLength(1)
  })

  test("asking to show a pull request the agent's command already offered offers it again", async () => {
    fakeGh([prExistsRule])
    const host = await startPlugin()
    toolCall(host, shell("gh pr create --fill", { output: "https://github.com/acme/web/pull/5" }))
    await waitFor(() => openPrs(host.events).length === 1)
    const tool = host.tools.find((item) => item.name === "show_pull_request") as AddedTool
    await tool.execute({ pullRequest: "acme/web#5" }, { sessionID: "ses_a" })
    expect(offered(host)).toEqual([
      ["acme/web", 5, true],
      ["acme/web", 5, false],
    ])
    expect(await host.rpc.agentPrs({ sessionIDs: ["ses_a"] })).toMatchObject({
      prs: { ses_a: [{ repo: "acme/web", number: 5, auto: false }] },
    })
  })
})

describe("GitHub MCP tools", () => {
  test.each([
    ["github_create_pull_request", { output: { number: 8, html_url: "https://github.com/acme/web/pull/8" } }],
    ["github.create_pull_request", { content: " acme/web#8\n" }],
    ["create_pull_request_with_copilot", { content: [{ type: "text", text: "https://github.com/acme/web/pull/8" }] }],
    ["gitea_pull_request_create", { output: "https://github.com/acme/web/pull/8" }],
    ["createPullRequest", { output: "https://github.com/acme/web/pull/8" }],
  ])("offers the pull request %s created", async (tool, result) => {
    const host = await startPlugin()
    toolCall(host, { tool, input: {}, status: "completed", result })
    await waitFor(() => openPrs(host.events).length > 0)
    expect(offered(host)).toEqual([["acme/web", 8, true]])
  })

  test.each([
    ["a review tool", "create_pull_request_review", "completed"],
    ["a tool merely named like one", "list_pull_requests", "completed"],
    ["a failed call", "github_create_pull_request", "error"],
  ])("ignores %s", async (_, tool, status) => {
    const host = await startPlugin()
    toolCall(host, {
      tool,
      input: {},
      status,
      result: { output: "https://github.com/acme/web/pull/8" },
      error: { message: "https://github.com/acme/web/pull/8" },
    })
    await settle()
    expect(openPrs(host.events)).toEqual([])
  })

  test("a result without a pull request link, or naming one inside other text, offers nothing", async () => {
    const host = await startPlugin()
    toolCall(host, { tool: "github_create_pull_request", input: {}, status: "completed", result: { content: "ok" } })
    toolCall(host, {
      tool: "github_create_pull_request",
      input: {},
      status: "completed",
      result: { content: "Created acme/web#8" },
    })
    await settle()
    expect(openPrs(host.events)).toEqual([])
  })
})
