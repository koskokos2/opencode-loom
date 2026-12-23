import { afterEach, beforeAll, expect, test } from "bun:test"
import { fakeGh, ghCalls, resetGh, type GhRule } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import {
  branchPullRequests,
  pullRequestList,
  searchReviewPullRequests,
  type BranchPullRequests,
} from "../../support/seams"
import { argValue, branchNode, cloneOf, httpsUrl, listNode, Q, reviewPrNode, uniqueRepo } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

/** A clone whose origin still has the name from before the rename. */
const renamed = () => {
  const old = uniqueRepo("old")
  return { old, now: uniqueRepo("now"), folder: cloneOf(httpsUrl(old)).dir }
}
const names = (...found: (string | null)[]): GhRule => ({
  args: [Q.names],
  json: { data: Object.fromEntries(found.map((name, i) => [`r${i}`, name && { nameWithOwner: name }])) },
})
const nameCalls = () => ghCalls().filter((call) => call.args.some((arg) => arg.startsWith("query=query { r0: ")))
const folderRepos = (directories: string[]) =>
  host.rpc.githubFolderRepos({ directories }) as Promise<{
    repos: Record<string, string>
    remotes: Record<string, string[]>
  }>

test("a folder is matched by its repository's current name, asked for once, and its remotes by both", async () => {
  const { old, now, folder } = renamed()
  fakeGh([names(now)])
  const expected = { repos: { [folder]: now }, remotes: { [folder]: [now, old] } }
  expect(await folderRepos([folder])).toEqual(expected)
  expect(await folderRepos([folder])).toEqual(expected)
  expect(nameCalls()).toHaveLength(1)
})

test("folders keep their origin's name while GitHub can't be asked", async () => {
  const { old, folder } = renamed()
  const other = cloneOf(httpsUrl(uniqueRepo())).dir
  fakeGh([{ args: ["graphql"], code: 1, stderr: "error connecting to api.github.com" }])
  expect((await folderRepos([folder])).repos).toEqual({ [folder]: old })
  // One that's gone or private doesn't hide the others' names.
  fakeGh([{ ...names(null), code: 1, stderr: "gh: Could not resolve to a Repository" }])
  expect(Object.keys((await folderRepos([folder, other])).repos)).toEqual([folder, other])
  expect(argValue(nameCalls()[0].args, "query")).not.toContain(old.split("/")[1])
})

test("a branch's PR has the same name as in the lists, which later reads use without asking", async () => {
  const { now, folder } = renamed()
  const block = { defaultBranchRef: { name: "main" }, nameWithOwner: now, b0: { nodes: [branchNode(3)] } }
  fakeGh([{ args: [Q.branches], json: { data: { viewer: { login: "alice" }, r0: block } } }])
  const { prs }: BranchPullRequests = await branchPullRequests([{ directory: folder, branch: "topic" }])
  expect(prs[folder].repo).toBe(now)
  expect((await folderRepos([folder])).repos).toEqual({ [folder]: now })
  expect(nameCalls()).toEqual([])
})

test("listed PRs are matched to the folder of a renamed repository, which links can still name the old way", async () => {
  const { old, now, folder } = renamed()
  const found = { data: { viewer: { login: "alice" }, search: { nodes: [listNode(now, 5)] } } }
  fakeGh([names(now), { args: [Q.light], json: found }])
  const result = await pullRequestList([folder], "requested")
  expect(result.repos).toEqual([now])
  expect(result.folders).toEqual({ [now]: [folder], [old]: [folder] })
  expect(result.requested?.map((pr) => pr.repo)).toEqual([now])
})

test("Review PR finds a renamed repository's PRs by text and by either name's link", async () => {
  const { old, now, folder } = renamed()
  const search = { data: { search: { nodes: [reviewPrNode(now, 3), reviewPrNode("octo/elsewhere", 4)] } } }
  const number = { data: { repository: { pullRequest: reviewPrNode(now, 3) } } }
  fakeGh([names(now), { args: [Q.reviewSearch], json: search }, { args: [Q.reviewNumber], json: number }])
  const result = await searchReviewPullRequests(folder, "")
  expect(result).toMatchObject({ status: "ok", repo: now })
  expect(result.items.map((item) => item.number)).toEqual([3])
  for (const name of [old, now])
    expect((await searchReviewPullRequests(folder, `https://github.com/${name}/pull/3`)).items).toHaveLength(1)
})

test("a link with the new name works before anything else has asked for it", async () => {
  const { now, folder } = renamed()
  const number = { data: { repository: { pullRequest: reviewPrNode(now, 3) } } }
  // Both names are asked for, and GitHub gives the current one for each.
  fakeGh([names(now, now), { args: [Q.reviewNumber], json: number }])
  expect((await searchReviewPullRequests(folder, `https://github.com/${now}/pull/3`)).status).toBe("ok")
})
