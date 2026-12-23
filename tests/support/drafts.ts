// Drafts a message in two panels of Desktop 2.5 and prints what each one's commit box and the notices show.
// Usage: bun --conditions=browser tests/support/drafts.ts, as Solid runs no effects in its server build.
import { plugin } from "bun"
import { createRoot } from "solid-js"
import { commitDrafts } from "../../src/changes-panel/caches"

// Bun can't compile Solid's JSX, and nothing here draws any.
plugin({
  name: "no-jsx",
  setup(build) {
    build.onLoad({ filter: /\/src\/.*\.tsx$/ }, async ({ path }) => ({
      contents: new Bun.Transpiler({
        loader: "tsx",
        tsconfig: { compilerOptions: { jsx: "react", jsxFactory: "undrawn", jsxFragmentFactory: "null" } },
      }).transformSync(await Bun.file(path).text()),
      loader: "js",
    }))
  },
})
const { createCommit } = await import("../../src/changes-panel/view/commit")

let head: string | undefined = "a"
let answer = Promise.withResolvers<object>()
const toasts: { title: string; actions?: { run: () => void }[] }[] = []
const rpc = {
  gitState: async () => {
    if (!head) throw new Error("Offline")
    return { states: [{ directory: "/repo", head }] }
  },
  gitDraftCommit: () => answer.promise,
}
function panel() {
  const none = () => undefined
  return createRoot((dispose) => {
    const commit = createCommit({
      changes: { loaded: true, files: [{ path: "a.ts", staged: "M" }], total: 1 },
      ctx: {
        t: (key: string) => key,
        toast: { show: (toast: (typeof toasts)[number]) => toasts.push(toast) },
        storage: {},
      },
      deps: { rpc: () => rpc, commitInstructions: none, snapshot: none, reviewChanges: none },
      ...{ filesVersion: () => 0, load: async () => {}, loadCommits: async () => {} },
      props: { sessionID: "one", directory: "/repo" },
    } as unknown as Parameters<typeof createCommit>[0])
    return { ...commit, dispose }
  })
}
const wait = () => Bun.sleep(5)
async function draft(view: ReturnType<typeof panel>, meanwhile = () => {}) {
  answer = Promise.withResolvers()
  const drafting = view.draftCommitMessage()
  await wait()
  meanwhile()
  answer.resolve({ ok: true, output: "", message: "Drafted" })
  await drafting
  const shown = { box: view.commitMsg(), toasts: toasts.map((toast) => toast.title) }
  view.updateCommitMsg("")
  toasts.length = 0
  return shown
}

const steps: Record<string, unknown> = {}
const first = panel()
await wait()
steps.plain = await draft(first)
steps.committedElsewhere = await draft(first, () => (head = "b"))
steps.unreadable = await draft(first, () => (head = undefined))
head = "b"

answer = Promise.withResolvers()
const drafting = first.draftCommitMessage()
first.updateCommitMsg("Mine")
answer.resolve({ ok: true, output: "", message: "Drafted" })
await drafting
first.dispose()
const second = panel()
await wait()
second.updateCommitMsg("Mine")
toasts[0]?.actions?.[0].run()
steps.usedAfterReload = { box: second.commitMsg(), kept: commitDrafts.get("/repo") }
console.log(JSON.stringify(steps))
