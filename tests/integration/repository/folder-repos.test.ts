import { beforeAll, expect, test } from "bun:test"
import { createRepo, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"

type FolderRepos = { repos: Record<string, string>; remotes: Record<string, string[]> }

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

const folderRepos = async (directories: string[]) => (await host.rpc.githubFolderRepos({ directories })) as FolderRepos

test("maps each folder to its origin's GitHub repository and lists its GitHub remotes, origin first then by name", async () => {
  const repo = createRepo()
  repo.git("remote", "add", "upstream", "https://github.com/acme/web")
  repo.git("remote", "add", "origin", "git@github.com:octo/web.git")
  repo.git("remote", "add", "mirror", "https://git.example.com/acme/web.git")
  repo.git("remote", "add", "backup", "ssh://git@github.com/octo/web-backup/")
  expect(await folderRepos([repo.dir])).toEqual({
    repos: { [repo.dir]: "octo/web" },
    remotes: { [repo.dir]: ["octo/web", "octo/web-backup", "acme/web"] },
  })
})

test("a folder without a GitHub origin still lists its other GitHub remotes", async () => {
  const repo = createRepo()
  repo.git("remote", "add", "upstream", "https://github.com/acme/web.git")
  expect(await folderRepos([repo.dir])).toEqual({ repos: {}, remotes: { [repo.dir]: ["acme/web"] } })
})

test("a single checkout lookup sees changed remotes before opening a PR thread file", async () => {
  const repo = createRepo()
  repo.git("remote", "add", "origin", "https://github.com/example/first.git")
  expect((await folderRepos([repo.dir])).remotes[repo.dir]).toEqual(["example/first"])
  repo.git("remote", "set-url", "origin", "https://github.com/example/second.git")
  expect((await folderRepos([repo.dir])).remotes[repo.dir]).toEqual(["example/second"])
})

test("skips relative folders, and folders without GitHub remotes", async () => {
  const plain = createRepo()
  plain.git("remote", "add", "origin", "https://git.example.com/acme/web.git")
  expect(await folderRepos(["relative/folder", plain.dir, tempDir("not-a-repo")])).toEqual({ repos: {}, remotes: {} })
})
