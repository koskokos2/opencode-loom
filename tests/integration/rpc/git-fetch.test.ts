import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tempDir } from "../../support/workspace"
import { startPlugin } from "../../support/plugin-host"

// Background fetch, as the sidebar sees it: it asks for its folders and learns which ones fetched, from the reply or
// from a `fetched` event that follows it. Every test uses its own repositories, because the server remembers when
// each repository last fetched.
let rpc: Awaited<ReturnType<typeof startPlugin>>["rpc"]
let events: Awaited<ReturnType<typeof startPlugin>>["events"]
const fixtures: string[] = []
const realNow = Date.now
let clockOffset = 0
beforeAll(async () => {
  Date.now = () => realNow() + clockOffset
  ;({ rpc, events } = await startPlugin())
})
afterAll(() => {
  Date.now = realNow
})
afterEach(() => {
  clockOffset = 0
  events.length = 0
  for (const directory of fixtures.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const PERIOD_MS = 60_000
// After the server answers it still runs a few git reads before starting a fetch, so an ask expected to start nothing
// is only certain once this long has passed without one starting.
const NO_START_MS = 1_000
const git = (directory: string, ...args: string[]) =>
  execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@e",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@e",
    },
  }).trim()
const waitFor = async (check: () => boolean, ms = 10_000) => {
  const started = realNow()
  while (!check()) {
    if (realNow() - started > ms) throw new Error("Timed out")
    await Bun.sleep(10)
  }
}

/**
 * A remote, a clone of it with a linked worktree, and a second clone that pushes to the remote. The clone reaches the
 * remote through a script that logs each fetch's start and end, and can be told to fail or to take longer.
 */
function fixture() {
  const root = tempDir("fetch")
  fixtures.push(root)
  const remote = join(root, "remote.git")
  const clone = join(root, "clone")
  const worktree = join(root, "worktree")
  const pusher = join(root, "pusher")
  const log = join(root, "fetches")
  const behaviour = join(root, "behaviour")
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], { stdio: "pipe" })
  execFileSync("git", ["clone", "-q", remote, pusher], { stdio: "pipe" })
  git(pusher, "commit", "-q", "--allow-empty", "-m", "first")
  git(pusher, "push", "-q", "origin", "HEAD:main")
  execFileSync("git", ["clone", "-q", remote, clone], { stdio: "pipe" })
  git(clone, "worktree", "add", "-q", "-b", "side", worktree)
  writeFileSync(log, "")
  writeFileSync(behaviour, "")
  const script = join(root, "transport.sh")
  // `behaviour` holds an optional delay in seconds and an optional error message, one per line.
  writeFileSync(
    script,
    `#!/bin/sh
echo start >> "${log}"
delay=$(sed -n 1p "${behaviour}")
message=$(sed -n 2p "${behaviour}")
[ -n "$delay" ] && sleep "$delay"
if [ -n "$message" ]; then echo "$message" >&2; code=1; else "$@"; code=$?; fi
echo end >> "${log}"
exit $code
`,
    { mode: 0o755 },
  )
  git(clone, "config", "protocol.ext.allow", "always")
  git(clone, "remote", "set-url", "origin", `ext::${script} git %s ${remote}`)
  const lines = (word: string) =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line === word).length
  return {
    root,
    clone,
    worktree,
    push() {
      git(pusher, "commit", "-q", "--allow-empty", "-m", `change ${realNow()}`)
      git(pusher, "push", "-q", "origin", "HEAD:main")
      return git(pusher, "rev-parse", "HEAD")
    },
    tracked: () => git(clone, "rev-parse", "origin/main"),
    /** Makes later fetches wait `delay` seconds, then fail with `message` when one is given. */
    behave: (delay = "", message = "") => writeFileSync(behaviour, `${delay}\n${message}\n`),
    failing: () => !!readFileSync(behaviour, "utf8").split("\n")[1],
    started: () => lines("start"),
    ended: () => lines("end"),
  }
}

type Repo = ReturnType<typeof fixture>
const fetchedDirectories = () =>
  events
    .filter((event) => event.event === "fetched")
    .map((event) => (event.data as { directories: string[] }).directories)
const reportedSince = (seen: number) => fetchedDirectories().slice(seen).flat()
const ask = (directories: string[], periodMs = PERIOD_MS) =>
  rpc.gitFetch({ directories, periodMs }, { signal: new AbortController().signal }) as Promise<{ fetched: string[] }>

/**
 * Asks to fetch `directories` of `repos` and returns every folder reported as fetched, by the reply or by `fetched`
 * events, once the fetches it was expected to start (`starts`) have ended and been reported.
 */
async function fetchFolders(repos: Repo[], directories: string[], { starts = true, periodMs = PERIOD_MS } = {}) {
  const seen = fetchedDirectories().length
  const before = repos.map((repo) => repo.started())
  const startedAny = () => repos.some((repo, i) => repo.started() > before[i])
  const { fetched } = await ask(directories, periodMs)
  if (starts) {
    // A fetch whose transport has just logged its end is still running until the server has read git's exit, and an
    // ask meanwhile starts nothing, so ask again until the expected fetch starts.
    const started = realNow()
    while (!startedAny()) {
      if (realNow() - started > 10_000) throw new Error("No fetch started")
      await Bun.sleep(50)
      if (!startedAny()) fetched.push(...(await ask(directories, periodMs)).fetched)
    }
  } else await Bun.sleep(NO_START_MS)
  await waitFor(() => repos.every((repo) => repo.started() === repo.ended()))
  // A successful fetch is reported once git has exited and the server has read its result.
  const succeeded = repos.filter((repo, i) => repo.started() > before[i] && !repo.failing())
  await waitFor(() => succeeded.every((repo) => reportedSince(seen).some((path) => path.startsWith(repo.root))))
  return [...fetched, ...reportedSince(seen)].sort()
}

test("fetches a repository once for all its worktrees and reports each of them", async () => {
  const repo = fixture()
  const head = repo.push()
  expect(repo.tracked()).not.toBe(head)
  expect(await fetchFolders([repo], [repo.clone, repo.worktree])).toEqual([repo.clone, repo.worktree].sort())
  expect(repo.tracked()).toBe(head)
  expect(repo.started()).toBe(1)
})

test("doesn't fetch a repository again within the period, even when asked for a shorter one", async () => {
  const repo = fixture()
  repo.push()
  expect(await fetchFolders([repo], [repo.clone], { periodMs: 1 })).toEqual([repo.clone])
  const head = repo.push()
  expect(await fetchFolders([repo], [repo.clone], { periodMs: 1, starts: false })).toEqual([])
  expect(repo.tracked()).not.toBe(head)
  clockOffset = PERIOD_MS + 1_000
  expect(await fetchFolders([repo], [repo.clone], { periodMs: 1 })).toEqual([repo.clone])
  expect(repo.tracked()).toBe(head)
})

test("asks that overlap fetch each repository once", async () => {
  const repo = fixture()
  repo.behave("", "fatal: network is unreachable")
  await Promise.all([
    fetchFolders([repo], [repo.clone]),
    fetchFolders([repo], [repo.worktree], { starts: false }),
    fetchFolders([repo], [repo.clone], { starts: false }),
  ])
  expect(repo.started()).toBe(1)
})

test("skips folders outside a repository and still fetches the others", async () => {
  const repo = fixture()
  const plain = tempDir("fetch-plain")
  fixtures.push(plain)
  const head = repo.push()
  expect(await fetchFolders([repo], [plain, "relative/path", repo.clone])).toEqual([repo.clone])
  expect(repo.tracked()).toBe(head)
})

test("a failed fetch reports nothing and is retried after the period", async () => {
  const repo = fixture()
  repo.behave("", "fatal: unable to access: Could not resolve host")
  expect(await fetchFolders([repo], [repo.clone])).toEqual([])
  expect(repo.started()).toBe(1)
  clockOffset = PERIOD_MS + 1_000
  expect(await fetchFolders([repo], [repo.clone])).toEqual([])
  expect(repo.started()).toBe(2)
})

test("a fetch refused for credentials stops fetching that repository", async () => {
  const repo = fixture()
  repo.behave("", "git@example.com: Permission denied (publickey).")
  expect(await fetchFolders([repo], [repo.clone])).toEqual([])
  clockOffset = PERIOD_MS + 1_000
  expect(await fetchFolders([repo], [repo.clone], { starts: false })).toEqual([])
  expect(repo.started()).toBe(1)
})

test("one repository's fetch doesn't hold back another's", async () => {
  const fast = fixture()
  const slow = fixture()
  const head = fast.push()
  slow.behave("1.5", "fatal: timed out")
  const asked = realNow()
  const reported = fetchFolders([fast, slow], [slow.clone, fast.clone])
  await waitFor(() => fetchedDirectories().some((directories) => directories.includes(fast.clone)))
  // The slow remote takes 1.5s; the fast repository is reported well before it gives up.
  expect(realNow() - asked).toBeLessThan(1_000)
  expect(slow.ended()).toBe(0)
  expect(await reported).toEqual([fast.clone])
  expect(fast.tracked()).toBe(head)
})

test("answers before the fetch finishes, and a second ask meanwhile doesn't start another", async () => {
  const repo = fixture()
  repo.behave("1", "fatal: timed out")
  const asked = realNow()
  await ask([repo.clone])
  expect(realNow() - asked).toBeLessThan(500)
  await waitFor(() => repo.started() === 1)
  // Even once the period is over, the fetch still running is the only one.
  clockOffset = PERIOD_MS + 1_000
  await ask([repo.clone])
  await waitFor(() => repo.ended() === 1)
  expect(repo.started()).toBe(1)
})

test("a folder tracking another remote or a local branch doesn't keep the rest of the repository from origin", async () => {
  const repo = fixture()
  const fork = join(repo.root, "fork.git")
  execFileSync("git", ["clone", "-q", "--bare", join(repo.root, "remote.git"), fork], { stdio: "pipe" })
  git(repo.clone, "remote", "add", "alice", fork)
  git(repo.clone, "fetch", "-q", "alice")
  git(repo.clone, "switch", "-q", "-c", "review", "--track", "alice/main")
  git(repo.worktree, "branch", "-q", "--set-upstream-to=main")
  const head = repo.push()
  git(join(repo.root, "pusher"), "push", "-q", fork, "HEAD:main")
  expect(await fetchFolders([repo], [repo.clone, repo.worktree])).toEqual([repo.clone, repo.worktree].sort())
  expect(repo.tracked()).toBe(head)
  expect(git(repo.clone, "rev-parse", "alice/main")).toBe(head)

  const next = repo.push()
  clockOffset = PERIOD_MS + 1_000
  expect(await fetchFolders([repo], [repo.worktree, repo.clone])).toEqual([repo.clone, repo.worktree].sort())
  expect(repo.tracked()).toBe(next)
})

test("a remote whose credentials fail doesn't stop origin", async () => {
  const repo = fixture()
  const log = join(repo.root, "refused")
  const script = join(repo.root, "refuse.sh")
  writeFileSync(log, "")
  writeFileSync(script, `#!/bin/sh\necho try >> "${log}"\necho "Permission denied (publickey)." >&2\nexit 1\n`, {
    mode: 0o755,
  })
  git(repo.clone, "remote", "add", "alice", `ext::${script} %s`)
  git(repo.clone, "config", "branch.main.remote", "alice")
  for (const offset of [0, PERIOD_MS + 1_000]) {
    clockOffset = offset
    const head = repo.push()
    expect(await fetchFolders([repo], [repo.clone])).toEqual([repo.clone])
    expect(repo.tracked()).toBe(head)
  }
  expect(readFileSync(log, "utf8")).toBe("try\n")
})
