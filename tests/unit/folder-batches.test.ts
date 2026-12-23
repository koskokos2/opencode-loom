import { afterEach, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createGitState } from "../../src/gui/git/git-state"
import { createRepoHealth } from "../../src/gui/git/repo-health"

// The server reads at most 100 folders per request, so more than that have to go in several.
const folders = Array.from({ length: 230 }, (_, i) => `/repo/${i}`)
const globals = { document: globalThis.document, window: globalThis.window }
afterEach(() => void Object.assign(globalThis, globals))

function host() {
  const asked: string[][] = []
  const listeners = new Map<string, () => void>()
  Object.assign(globalThis, {
    document: { hidden: false, hasFocus: () => true, addEventListener: () => {}, removeEventListener: () => {} },
    window: {
      addEventListener: (name: string, run: () => void) => listeners.set(name, run),
      removeEventListener: () => {},
    },
  })
  const answer = (result: unknown) => async (input: { directories: string[] }) => {
    asked.push(input.directories)
    return result
  }
  const methods = {
    gitFetch: answer({ fetched: [] }),
    gitHealth: answer({ repos: [] }),
    gitState: async () => ({ states: [], checks: [] }),
    events: { on: () => () => {} },
  }
  return { asked, listeners, server: () => ({ client: { rpc: () => methods } }) }
}
const requests = { schedule: (_lane: string, run: () => unknown) => run() }

test("repository health asks about every folder", async () => {
  const { asked, server } = host()
  const { checkRepoHealth } = createRepoHealth({
    ctx: { signal: new AbortController().signal },
    gitDirectories: () => folders,
    gitStates: () => ({}),
    isDisposed: () => false,
    requests,
    server,
    stores: { maintenance: { value: { enabled: true, branches: 1, stashes: 1 } } },
  } as unknown as Parameters<typeof createRepoHealth>[0])
  await checkRepoHealth(true)
  expect(asked.map((batch) => batch.length)).toEqual([100, 100, 30])
  expect(asked.flat()).toEqual(folders)
})

test("background fetching asks about every folder", async () => {
  const { asked, listeners, server } = host()
  const stop = createRoot((dispose) => {
    createGitState({
      baseHints: () => [],
      busyRoots: () => [],
      ctx: { sessions: { current: () => undefined } },
      isDisposed: () => false,
      projects: () => [{ directories: folders }],
      requests,
      saveSnapshot: () => {},
      server,
      sessions: () => [],
      sessionsById: () => new Map(),
      snapshot: { git: [] },
      stores: { folders: { value: { hidden: [] } }, fetch: { value: { minutes: 3 } } },
    } as unknown as Parameters<typeof createGitState>[0])
    return dispose
  })
  try {
    listeners.get("focus")?.()
    await Bun.sleep(0)
    expect(asked.map((batch) => batch.length)).toEqual([100, 100, 30])
    expect(asked.flat().sort()).toEqual([...folders].sort())
  } finally {
    stop()
  }
})
