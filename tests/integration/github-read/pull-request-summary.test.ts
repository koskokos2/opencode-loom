import { afterEach, beforeAll, expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery, resetGh } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { LOGGED_OUT, time } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

const node = {
  id: "PR_7",
  number: 7,
  title: "Add refunds",
  url: "https://github.com/acme/web/pull/7",
  isDraft: true,
  state: "OPEN",
  createdAt: "2026-03-01T10:00:00Z",
  updatedAt: "2026-03-02T10:00:00Z",
  headRefName: "refunds",
  baseRefName: "main",
  headRefOid: "a".repeat(40),
  baseRefOid: "b".repeat(40),
  isCrossRepository: false,
  additions: 12,
  deletions: 3,
  body: null,
  author: { login: "alice", name: "Alice A", url: "https://github.com/alice", avatarUrl: "https://avatars.example/a" },
}
const reply = (pullRequest: unknown) =>
  fakeGh([
    { args: ["/pullRequest\\(number/"], json: { data: { viewer: { login: "me" }, repository: { pullRequest } } } },
  ])
const summary = (repo = "acme/web") => host.rpc.githubPullRequestSummary({ repo, number: 7 })

test("reads the header in one call that leaves out everything GitHub is slow to work out", async () => {
  reply(node)
  expect(await summary()).toEqual({
    pr: {
      id: "PR_7",
      viewer: "me",
      headSha: "a".repeat(40),
      baseSha: "b".repeat(40),
      fork: false,
      repo: "acme/web",
      number: 7,
      title: "Add refunds",
      url: "https://github.com/acme/web/pull/7",
      author: "alice",
      authorProfile: { name: "Alice A", url: "https://github.com/alice", avatarUrl: "https://avatars.example/a" },
      draft: true,
      state: "OPEN",
      created: time("2026-03-01T10:00:00Z"),
      updated: time("2026-03-02T10:00:00Z"),
      branch: "refunds",
      base: "main",
      additions: 12,
      deletions: 3,
      description: "",
    },
  })
  const calls = ghCalls()
  expect(calls).toHaveLength(1)
  expect(graphqlQuery(calls[0])).not.toMatch(/merge|review|statusCheckRollup|comments/i)
})

test("a deleted author is a ghost", async () => {
  reply({ ...node, author: null })
  expect(await summary()).toMatchObject({ pr: { author: "ghost", authorProfile: {} } })
})

test("gives nothing when GitHub can't be read, and never asks for an invalid repository", async () => {
  reply(null)
  expect(await summary()).toEqual({})
  fakeGh([{ args: ["graphql"], code: 1, stderr: LOGGED_OUT }])
  expect(await summary()).toEqual({})
  resetGh()
  expect(await summary("acme")).toEqual({})
  expect(ghCalls()).toEqual([])
})
