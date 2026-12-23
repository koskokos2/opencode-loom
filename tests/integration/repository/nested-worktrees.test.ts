import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
// @ts-expect-error The Desktop plugin is plain JavaScript, checked by its own project.
import { worktrees } from "../../../gui/worktrees"
import { nestedCheckouts } from "../../../src/git/nested"
import type { RemoveWorktreeDeps } from "../../../src/gui/git/remove-worktree"
import { createRemoveWorktree } from "../../../src/gui/git/remove-worktree"
import { createRepo, git, type Repo } from "../../support/git-fixture"
// @ts-expect-error A plain JavaScript stand-in.
import { signal } from "../../support/native-host"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
// @ts-expect-error A plain JavaScript stand-in.
import { tasks } from "../../support/tasks"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

let timers: ReturnType<typeof tasks>
beforeEach(() => {
  timers = tasks()
  rpc = loomHost()
})
afterEach(() => timers.restore())

/** A repository with a linked worktree that ignores `nested/`. */
function linked() {
  const repo = createRepo({ files: { ".gitignore": "nested/\n" } })
  const path = join(realpathSync(dirname(repo.dir)), `${repo.dir.split("/").at(-1)}-topic`)
  repo.git("worktree", "add", "-q", "-b", "topic", path)
  mkdirSync(join(path, "nested"))
  return { repo, path }
}
function addWorktree(owner: Repo, path: string) {
  owner.git("worktree", "add", "-q", "--detach", path)
  writeFileSync(join(path, "work.txt"), "unsaved\n")
}
function addClone(path: string) {
  git(dirname(path), "init", "-q", path)
  writeFileSync(join(path, "work.txt"), "unsaved\n")
}

/** A clean linked worktree with the submodule `lib` checked out, whose own submodule is `deep`. */
function withSubmodule() {
  const allow = ["-c", "protocol.file.allow=always", "submodule"]
  const [deep, lib] = [createRepo(), createRepo()]
  lib.git(...allow, "add", "-q", deep.dir, "deep")
  lib.commit("Add deep")
  const { repo, path } = linked()
  git(path, ...allow, "add", "-q", lib.dir, "lib")
  git(path, "commit", "-qm", "Add lib")
  git(path, ...allow, "update", "-q", "--init", "--recursive")
  return { repo, path, lib: join(path, "lib") }
}
const loomHost = () => ({
  ...host.rpc,
  gitNested: ({ directory }: { directory: string }) => nestedCheckouts(directory),
  gitState: (input: Parameters<PluginHost["rpc"]["gitState"]>[0]) => host.rpc.gitState(input, host.signal()),
})
let rpc: ReturnType<typeof loomHost>

let otherProjects: { id: string; canonical: string; directories: string[] }[] = []
afterEach(() => void (otherProjects = []))

type Outcome = { confirms: string[]; messages: string[]; archived: string[]; opened: unknown[]; attempts: number }
type Remove = (repo: Repo, path: string, confirmed?: () => void) => Promise<Outcome>

/** Removes the worktree the way OpenCode does. */
function hostRemove(repo: Repo, path: string, force: boolean) {
  try {
    repo.git("worktree", "remove", ...(force ? ["--force"] : []), path)
  } catch (error) {
    const message = String(error)
    return { message, forceRequired: /contains modified or untracked files/.test(message) }
  }
}

const removeIn25: Remove = async (repo, path, confirmed) => {
  const out: Outcome = { confirms: [], messages: [], archived: [], opened: [], attempts: 0 }
  const text = (key: string, values?: object) => key + (values ? JSON.stringify(values) : "")
  const deps = {
    archivingHere: new Set(),
    ctx: {
      sessions: { current: () => ({ id: "one", server: { data: { session: { root: (id: string) => id } } } }) },
      t: text,
      plural: text,
      dialogs: {
        confirm: async ({ description }: { description: string }) => {
          out.confirms.push(description)
          confirmed?.()
          return true
        },
      },
      toast: {
        show: ({ title, description = "" }: { title: string; description?: string }) => {
          out.messages.push(`${title} ${description}`)
          return { dismiss() {} }
        },
      },
    },
    gitStates: () => ({}),
    newSession: async (folder: string) => void out.opened.push(folder),
    openSession: (id: string) => out.opened.push(id),
    running: () => false,
    scheduleLoad() {},
    sessions: () => [],
    setArchived: async (id: string) => void out.archived.push(id),
    visited: [],
    worktreeSessions: async () => [{ id: "one" }],
  } as unknown as RemoveWorktreeDeps
  const client = {
    rpc: () => rpc,
    worktree: {
      remove: async ({ force }: { force: boolean }) => {
        out.attempts++
        const failure = hostRemove(repo, path, force)
        if (failure) throw Object.assign(new Error(failure.message), { data: failure })
      },
    },
  } as unknown as Parameters<ReturnType<typeof createRemoveWorktree>>[0]
  await createRemoveWorktree(deps)(client, "p", repo.dir, path)
  return out
}

const removeIn26: Remove = async (repo, path, confirmed) => {
  const out: Outcome = { confirms: [], messages: [], archived: [], opened: [], attempts: 0 }
  const row = { id: "one", projectID: "p", title: "One", location: { directory: path }, time: { created: 1 } }
  const services = {
    Server: {
      IsLive: () => true,
      EncodeUri: encodeURIComponent,
      OnEvent: () => signal(),
      RequestAsync: async (method: string, url: string, body: { force: boolean }) => {
        if (method === "GET") return { ok: true, json: { data: url.includes("?") ? [row] : row } }
        if (method === "PATCH") {
          out.archived.push("one")
          return { ok: true }
        }
        out.attempts++
        const failure = hostRemove(repo, path, body.force)
        return failure ? { ok: false, json: { data: failure } } : { ok: true, json: {} }
      },
    },
    Dialog: {
      IsOpen: () => false,
      AnyOpen: () => false,
      ConfirmAsync: async ({ body }: { body: string }) => {
        out.confirms.push(body)
        confirmed?.()
        return true
      },
    },
    Toast: {
      Show: ({ title, description = "" }: { title: string; description?: string }) => {
        out.messages.push(`${title} ${description}`)
        return { Dismiss() {} }
      },
      Error: (title: string) => out.messages.push(title),
    },
    Tabs: { List: () => [], Open: (tab: unknown) => out.opened.push(tab), Close() {} },
    Composer: { IsEmpty: () => true },
    Sessions: {
      Routed: () => ({ id: "one", serverId: "local", directory: path }),
      RoutedChanged: signal(),
      Get: () => null,
    },
    System: { Now: () => 1, RandomId: () => "run" },
  }
  const data = {
    // The project doesn't know about anything inside the folder.
    projects: () => [{ id: "p", canonical: repo.dir, directories: [repo.dir, path] }, ...otherProjects],
    rpc: (method: "gitNested" | "gitState", input: never) =>
      (rpc[method] as (input: unknown, context: unknown) => Promise<unknown>)(input, host.signal()),
    index: { list: () => [] },
    agents: { running: new Map() },
    archiving: new Set(),
    refresh() {},
  }
  const actions = { failures: new Map(), show() {}, fix() {} }
  await worktrees({ Disposing: { Connect() {} }, services }, data, () => false, actions).run("worktree-remove", path)
  return out
}

for (const [version, remove] of [
  ["2.5", removeIn25],
  ["2.6", removeIn26],
] as const) {
  test(`${version}: a worktree inside an ignored folder stops the deletion before anything is asked or archived`, async () => {
    const { repo, path } = linked()
    const other = createRepo()
    for (const owner of [repo, other]) {
      const inner = join(path, "nested/inner")
      addWorktree(owner, inner)
      const { confirms, messages, archived, opened, attempts } = await remove(repo, path)
      expect({ confirms, archived, opened, attempts }).toEqual({ confirms: [], archived: [], opened: [], attempts: 0 })
      expect(messages.join()).toContain("nested/inner")
      expect(existsSync(join(inner, "work.txt"))).toBe(true)
      owner.git("worktree", "remove", "--force", inner)
    }
  })

  test(`${version}: a worktree added while the confirmation is open stops the deletion too, also a forced one`, async () => {
    for (const dirty of [false, true]) {
      const { repo, path } = linked()
      if (dirty) writeFileSync(join(path, "untracked.txt"), "")
      let shown = 0
      const inner = join(path, "nested/inner")
      const result = await remove(repo, path, () => {
        if (++shown === (dirty ? 2 : 1)) addWorktree(repo, inner)
      })
      expect(result).toMatchObject({ archived: [], opened: [], attempts: dirty ? 1 : 0 })
      expect(result.messages.join()).toContain("nested/inner")
      expect(existsSync(join(inner, "work.txt"))).toBe(true)
    }
  })

  test(`${version}: the confirmation names another repository in an ignored folder`, async () => {
    const { repo, path } = linked()
    addClone(join(path, "nested/clone"))
    const { confirms, archived } = await remove(repo, path)
    expect(confirms).toHaveLength(1)
    expect(confirms[0]).toContain("nested/clone")
    expect(existsSync(path)).toBe(false)
    expect(archived).toEqual(["one"])
  })

  test(`${version}: a repository that is a project of its own is named too, and its worktree still stops the deletion`, async () => {
    const { repo, path } = linked()
    const clone = join(path, "nested/clone")
    addClone(clone)
    otherProjects = [{ id: "q", canonical: clone, directories: [clone] }]
    const { confirms, archived } = await remove(repo, path)
    expect(confirms.join()).toContain("nested/clone")
    expect({ archived, there: existsSync(path) }).toEqual({ archived: ["one"], there: false })

    const other = createRepo()
    const second = linked()
    const inner = join(second.path, "nested/inner")
    addWorktree(other, inner)
    otherProjects = [{ id: "q", canonical: other.dir, directories: [other.dir, inner] }]
    expect(await remove(second.repo, second.path)).toMatchObject({ confirms: [], attempts: 0 })
    expect(existsSync(join(inner, "work.txt"))).toBe(true)
  })

  test(`${version}: a clean worktree with submodules is deleted after a second confirmation`, async () => {
    const { repo, path } = withSubmodule()
    const { confirms, attempts, archived } = await remove(repo, path)
    expect(confirms).toHaveLength(2)
    expect(confirms[1]).toContain(version === "2.5" ? "worktree.submodulesClean" : "found no unsaved work")
    expect({ attempts, archived, there: existsSync(path) }).toEqual({ attempts: 2, archived: ["one"], there: false })
  })

  test(`${version}: the second confirmation names unsaved work in submodules, and local changes`, async () => {
    const { repo, path, lib } = withSubmodule()
    writeFileSync(join(lib, "stashed.txt"), "")
    git(lib, "stash", "-qu")
    git(join(lib, "deep"), "commit", "-q", "--allow-empty", "-m", "Mine")
    writeFileSync(join(lib, "one.txt"), "")
    writeFileSync(join(path, "local.txt"), "")
    const { confirms } = await remove(repo, path)
    // The commit in `deep` is also a change in `lib`.
    expect(confirms[1]).toContain("lib: 2 uncommitted files, 1 stash")
    expect(confirms[1]).toContain("lib/deep: 1 commit not on a remote branch")
    expect(confirms[1]).toContain(version === "2.5" ? "worktree.deleteChanges2" : "2 files have local changes.")
  })

  test(`${version}: work added to a submodule while the second confirmation is open stops the deletion`, async () => {
    const { repo, path, lib } = withSubmodule()
    let shown = 0
    const { attempts, archived } = await remove(repo, path, () => {
      if (++shown === 2) git(lib, "commit", "-q", "--allow-empty", "-m", "Mine")
    })
    expect({ shown, attempts, archived, there: existsSync(lib) }).toEqual({
      ...{ shown: 2, attempts: 1 },
      ...{ archived: [], there: true },
    })
  })

  test(`${version}: a submodule that can't be checked isn't called clean`, async () => {
    const { repo, path, lib } = withSubmodule()
    const gitDir = git(lib, "rev-parse", "--absolute-git-dir")
    writeFileSync(join(gitDir, "refs/stash"), `${"1".repeat(40)}\n`)
    const { confirms } = await remove(repo, path)
    expect(confirms[1]).toContain(version === "2.5" ? "worktree.submodulesUnchecked" : "couldn’t check every submodule")
    expect(confirms[1]).not.toMatch(/submodulesClean|found no unsaved/)
  })

  test(`${version}: a repository that appears after the confirmation stops the deletion`, async () => {
    const { repo, path } = linked()
    const clone = join(path, "nested/clone")
    const { archived, attempts, messages } = await remove(repo, path, () => addClone(clone))
    expect({ archived, attempts }).toEqual({ archived: [], attempts: 0 })
    expect(messages.join()).toContain(version === "2.5" ? "worktree.nestedChanged" : "The worktree changed.")
    expect(existsSync(join(clone, "work.txt"))).toBe(true)
  })

  test(`${version}: worktrees beside the folder, deleted ones and links don't stop it`, async () => {
    const { repo, path } = linked()
    addWorktree(repo, `${path}-two`)
    const gone = join(path, "nested/gone")
    repo.git("worktree", "add", "-q", "--detach", gone)
    git(path, "clean", "-ffdxq")
    mkdirSync(join(path, "nested"))
    symlinkSync(`${path}-two`, join(path, "nested/link"))
    expect((await remove(repo, path)).archived).toEqual(["one"])
    expect(existsSync(path)).toBe(false)
    expect(existsSync(join(`${path}-two`, "work.txt"))).toBe(true)
  })
}

test("a folder reached through a link still shows the worktree inside it", async () => {
  const { repo, path } = linked()
  addWorktree(repo, join(path, "nested/inner"))
  symlinkSync(path, `${path}-link`)
  expect(await nestedCheckouts(`${path}-link`)).toMatchObject({ worktrees: ["nested/inner"] })
})

test("bare and broken repositories count, a folder that is only named .git doesn't", async () => {
  const { path } = linked()
  git(path, "init", "-q", "--bare", "nested/bare.git")
  mkdirSync(join(path, "nested/broken"))
  writeFileSync(join(path, "nested/broken/.git"), "gitdir: /gone/.git/worktrees/broken\n")
  mkdirSync(join(path, "nested/named/.git"), { recursive: true })
  expect(await nestedCheckouts(path)).toEqual({
    worktrees: ["nested/broken"],
    repositories: ["nested/bare.git"],
    complete: true,
  })
})

test("running out of time is reported, with the repository's own worktrees still found", async () => {
  const { repo, path } = linked()
  addWorktree(repo, join(path, "nested/inner"))
  expect(await nestedCheckouts(path, -1)).toEqual({ worktrees: ["nested/inner"], repositories: [], complete: false })
})

test("a worktree whose repository is gone, and a folder that is gone, can still be looked at", async () => {
  const { repo, path } = linked()
  addClone(join(path, "nested/clone"))
  repo.remove(".git")
  expect(await nestedCheckouts(path)).toEqual({ worktrees: [], repositories: ["nested/clone"], complete: true })
  expect(await nestedCheckouts(join(path, "nowhere"))).toEqual({ worktrees: [], repositories: [], complete: true })
})

test("a submodule whose checkout is gone still shows its stash and commits", async () => {
  const { path, lib } = withSubmodule()
  writeFileSync(join(lib, "stashed.txt"), "")
  git(lib, "stash", "-qu")
  git(lib, "commit", "-q", "--allow-empty", "-m", "Mine")
  rmSync(lib, { recursive: true })
  expect((await nestedCheckouts(path)).submodules).toEqual({
    unsaved: ["lib (not checked out): 1 stash, 1 commit not on a remote branch"],
    complete: true,
  })
})

test("a submodule with its Git folder inside it is found, one never checked out isn't", async () => {
  const { repo, path } = linked()
  git(path, "clone", "-q", createRepo().dir, "lib")
  git(path, "-c", "advice.addEmbeddedRepo=false", "add", "lib")
  git(path, "commit", "-qm", "Add lib")
  git(join(path, "lib"), "commit", "-q", "--allow-empty", "-m", "Mine")
  expect((await nestedCheckouts(path)).submodules).toEqual({
    unsaved: ["lib: 1 commit not on a remote branch"],
    complete: true,
  })
  const other = `${path}-other`
  repo.git("worktree", "add", "-q", "--detach", other, "topic")
  expect(await nestedCheckouts(other)).toEqual({ worktrees: [], repositories: [], complete: true })
})

test("gitNested doesn't call a shallow submodule's fetched commit unsaved, only what was committed on it", async () => {
  const allow = ["-c", "protocol.file.allow=always", "submodule"]
  const lib = createRepo()
  lib.git("config", "uploadpack.allowAnySHA1InWant", "true")
  const { path } = linked()
  git(path, ...allow, "add", "-q", `file://${lib.dir}`, "lib")
  git(path, "commit", "-qm", "Add lib")
  git(path, "submodule", "deinit", "-q", "--all")
  rmSync(join(git(path, "rev-parse", "--absolute-git-dir"), "modules"), { recursive: true })
  lib.commit("Newer")
  lib.commit("Newest")
  git(path, ...allow, "update", "-q", "--init", "--depth", "1")
  const nested = () => host.rpc.gitNested({ directory: path }, host.signal())
  expect(await nested()).toMatchObject({ submodules: { unsaved: [], complete: true } })

  git(join(path, "lib"), "commit", "-q", "--allow-empty", "-m", "Mine")
  git(path, "commit", "-qam", "Point at mine")
  expect(await nested()).toMatchObject({
    submodules: { unsaved: ["lib: 1 commit not on a remote branch"], complete: true },
  })
})

test("gitNested names a commit in a full submodule that the parent already records", async () => {
  const { path, lib } = withSubmodule()
  git(lib, "checkout", "-q", "--detach")
  git(lib, "commit", "-q", "--allow-empty", "-m", "Mine")
  git(path, "commit", "-qam", "Point at mine")
  expect(await host.rpc.gitNested({ directory: path }, host.signal())).toMatchObject({
    submodules: { unsaved: ["lib: 1 commit not on a remote branch"], complete: true },
  })
})
