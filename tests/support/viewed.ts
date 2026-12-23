// Marks files viewed in one Changes panel that moves between two PRs, and prints what GitHub is asked and what shows.
// Usage: bun --conditions=browser tests/support/viewed.ts, as Solid runs no effects in its server build.
import { createRoot, createSignal } from "solid-js"
import { viewedMemory, viewedWrites } from "../../src/changes-panel/caches"
import { createViewed } from "../../src/changes-panel/view/viewed"

type Reply = { ok: boolean; output: string }
const head = "a".repeat(40)
const prOf = (number: number) => ({ repo: "example/demo", number, id: `PR${number}`, headSha: head, baseSha: "b" })
const wait = () => Bun.sleep(5)

async function panel() {
  viewedMemory.clear()
  viewedWrites.clear()
  const writes: { prId: string; viewed: boolean; reply: (value: Reply) => void }[] = []
  const collapsed: Record<string, boolean> = {}
  const marks: Record<number, Record<string, string>> = { 1: { "a.ts": "UNVIEWED" }, 2: { "a.ts": "UNVIEWED" } }
  let held: Promise<void> | undefined
  const [number, setNumber] = createSignal(1)
  const rpc = {
    githubViewedFiles: async (input: { number: number }) => {
      await held
      return { ok: true, output: "", files: { ...marks[input.number] } }
    },
    githubSetViewed: ({ prId, viewed }: { prId: string; viewed: boolean }) =>
      new Promise<Reply>((reply) => writes.push({ prId, viewed, reply })),
  }
  const { view, dispose } = createRoot((end) => ({
    dispose: end,
    view: createViewed({
      commits: () => ({ head, baseSha: "b" }),
      commitView: () => "all",
      ctx: { t: (key: string) => key, toast: { show() {} } },
      deps: { rpc: () => rpc, prefs: { ignoreWhitespace: () => false } },
      listedPaths: () => ["a.ts"],
      loadCollapsed() {},
      moveOnFrom() {},
      preview: () => undefined,
      pullRequest: () => prOf(number()),
      read: (_lane: string, _label: string, task: () => unknown) => task(),
      remote: () => false,
      remoteFiles: {},
      setCollapsedFiles: (path: string, on: boolean) => (collapsed[path] = on),
      spotKey: () => "one",
      visible: () => true,
    } as unknown as Parameters<typeof createViewed>[0]),
  }))
  await wait()
  return {
    view,
    writes,
    marks,
    collapsed,
    dispose,
    asked: () => writes.map(({ prId, viewed }) => `${prId} ${viewed}`),
    move: async (to: number) => {
      setNumber(to)
      await wait()
    },
    hold: (until: Promise<void>) => void (held = until),
  }
}
const ok = { ok: true, output: "" }
const steps: Record<string, unknown> = {}
{
  // The same file is ticked in the second PR while the first PR's tick is on its way, then unticked there.
  const { view, writes, asked, move, dispose } = await panel()
  void view.toggleViewed("a.ts")
  await wait()
  await move(2)
  void view.toggleViewed("a.ts")
  await wait()
  void view.toggleViewed("a.ts")
  for (let i = 0; i < 4; i++) {
    writes[i]?.reply(ok)
    await wait()
  }
  steps.both = asked()
  dispose()
}
{
  // The first PR's tick fails once the panel shows the second.
  const { view, writes, marks, collapsed, move, dispose } = await panel()
  marks[2]["a.ts"] = "VIEWED"
  await view.loadViewed(true)
  void view.toggleViewed("a.ts")
  await wait()
  await move(2)
  await view.loadViewed(true)
  collapsed["a.ts"] = true
  writes[0].reply({ ok: false, output: "Rate limited" })
  await wait()
  const second = view.viewedState("a.ts")
  await move(1)
  steps.failedAway = { second, collapsed: collapsed["a.ts"], first: view.viewedState("a.ts") }
  dispose()
}
{
  // The second PR's marks take a while to arrive.
  const { view, writes, move, hold, dispose } = await panel()
  void view.toggleViewed("a.ts")
  await wait()
  writes[0].reply(ok)
  await wait()
  const reading = Promise.withResolvers<void>()
  hold(reading.promise)
  await move(2)
  steps.unread = view.viewedState("a.ts") ?? "none"
  reading.resolve()
  await wait()
  steps.read = view.viewedState("a.ts")
  dispose()
}
console.log(JSON.stringify(steps))
