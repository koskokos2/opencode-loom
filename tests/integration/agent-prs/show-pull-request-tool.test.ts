import { afterEach, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, resetGh } from "../../support/fake-gh"
import { startPlugin, type AddedTool, type PluginHost } from "../../support/plugin-host"
import { openPrs, prExistsRule, sessionTree } from "./helpers"

afterEach(resetGh)

const tool = (host: PluginHost) => host.tools.find((item) => item.name === "show_pull_request") as AddedTool
const show = (host: PluginHost, pullRequest: string, sessionID = "ses_root") =>
  tool(host).execute({ pullRequest }, { sessionID })

test("adds a show_pull_request tool that takes a pull request reference", async () => {
  const host = await startPlugin()
  const added = tool(host)
  expect(added.description).toContain("PR panel")
  expect(added.input).toEqual({
    type: "object",
    properties: { pullRequest: { type: "string", description: "The pull request's URL, or owner/repo#number." } },
    required: ["pullRequest"],
    additionalProperties: false,
  })
})

describe("references", () => {
  test.each([
    ["a pull request URL", "https://github.com/acme/web/pull/12"],
    ["a URL to one of its tabs", "see https://github.com/acme/web/pull/12/files#diff"],
    ["owner/repo#number", "  acme/web#12 "],
  ])("offers the pull request from %s", async (_, reference) => {
    fakeGh([prExistsRule])
    const host = await startPlugin()
    const before = Date.now()
    const result = await show(host, reference)
    expect(result.content).toBe(
      "Added acme/web#12 as a PR tab beside this session. If OpenCode Desktop isn't open, the tab appears when the user opens this session there.",
    )
    const [offer] = openPrs(host.events)
    expect(offer).toEqual({ sessionID: "ses_root", repo: "acme/web", number: 12, auto: false, at: offer.at })
    expect(offer.at).toBeGreaterThanOrEqual(before)
    expect(host.storage.entries.get("agent-pr/ses_root")).toEqual({
      prs: [{ repo: "acme/web", number: 12, auto: false, at: offer.at }],
      at: offer.at,
    })
  })

  test.each(["#12", "https://github.com/acme/web/issues/12", "acme#12", "acme/web#twelve"])(
    "rejects %p without asking GitHub",
    async (reference) => {
      fakeGh([prExistsRule])
      const host = await startPlugin()
      expect(await show(host, reference)).toEqual({
        content: "Expected a GitHub pull request URL or owner/repo#number.",
      })
      expect(ghCalls()).toEqual([])
      expect(openPrs(host.events)).toEqual([])
    },
  )
})

describe("checking that the pull request exists", () => {
  test("asks GitHub's GraphQL API for the pull request by owner, name and number", async () => {
    fakeGh([prExistsRule])
    const host = await startPlugin()
    await show(host, "acme/web#12")
    const [call] = ghCalls()
    expect(call.args.slice(0, 3)).toEqual(["api", "graphql", "-f"])
    expect(call.args.slice(4)).toEqual(["-f", "owner=acme", "-f", "name=web", "-F", "number=12"])
    expect(call.args[3]).toContain("pullRequest(number:$number)")
  })

  test.each([
    "GraphQL: Could not resolve to a PullRequest with the number of 12. (repository.pullRequest)",
    "GraphQL: Could not resolve to a Repository with the name 'acme/web'. (repository)",
  ])("doesn't offer a number GitHub says isn't a pull request: %s", async (stderr) => {
    fakeGh([{ args: ["graphql"], stderr, code: 1 }])
    const host = await startPlugin()
    expect(await show(host, "acme/web#12")).toEqual({
      content: "acme/web#12 isn't a pull request (it may be an issue, or not exist).",
    })
    expect(openPrs(host.events)).toEqual([])
    expect([...host.storage.entries.keys()]).toEqual([])
  })

  test("offers the pull request anyway when gh can't tell", async () => {
    fakeGh([{ args: ["graphql"], stderr: "gh: To get started with GitHub CLI, please run: gh auth login", code: 4 }])
    const host = await startPlugin()
    expect((await show(host, "acme/web#12")).content).toStartWith("Added acme/web#12")
    expect(openPrs(host.events)).toHaveLength(1)
  })
})

describe("the session it belongs to", () => {
  test("a subagent's pull request is offered to the session the user started", async () => {
    fakeGh([prExistsRule])
    const sessions = sessionTree({ ses_child: "ses_parent", ses_parent: "ses_root", ses_root: null })
    const host = await startPlugin({ session: sessions })
    await show(host, "acme/web#12", "ses_child")
    expect(openPrs(host.events).map((offer) => offer.sessionID)).toEqual(["ses_root"])
    expect([...host.storage.entries.keys()]).toEqual(["agent-pr/ses_root"])
    expect(sessions.asked).toEqual(["ses_child", "ses_parent", "ses_root"])
  })

  test("follows at most ten parents", async () => {
    fakeGh([prExistsRule])
    const parents: Record<string, string | null> = { ses_15: null }
    for (let i = 0; i < 15; i++) parents[`ses_${i}`] = `ses_${i + 1}`
    const host = await startPlugin({ session: sessionTree(parents) })
    await show(host, "acme/web#12", "ses_0")
    expect(openPrs(host.events).map((offer) => offer.sessionID)).toEqual(["ses_10"])
  })

  test("a session the host can't find keeps its own pull requests", async () => {
    fakeGh([prExistsRule])
    const host = await startPlugin()
    await show(host, "acme/web#12", "ses_unknown")
    expect(openPrs(host.events).map((offer) => offer.sessionID)).toEqual(["ses_unknown"])
  })
})
