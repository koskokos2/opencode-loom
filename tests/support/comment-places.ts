// Moves a mounted panel between sessions and prints what it shows after each step.
// Usage: bun --conditions=browser tests/support/comment-places.ts, as Solid runs no effects in its server build.
import { batch, createRoot, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { parsePatch } from "../../src/diff/parse"
import type { LineSelection } from "../../src/changes-panel/line-selection"
import { createCommentKeeper } from "../../src/changes-panel/view/comment-keeper"

const diff = (value: string) => parsePatch(`@@ -1,4 +1,4 @@\n one\n-old\n+${value}\n two\n three\n`)

/** The panel of Desktop 2.5, which stays mounted while the window moves to another session. */
function panel() {
  const [place, setPlace] = createSignal("one\n/one")
  const [commentOpen, setCommentOpen] = createSignal(false)
  const [lineSelection, setLineSelection] = createSignal<LineSelection>()
  const [fileAsk, setFileAsk] = createSignal<string>()
  const [fileAskText, setFileAskText] = createSignal("")
  const [draft, setDraft] = createStore<{ text: string; to: "agent" | "pr" }>({ text: "", to: "agent" })
  const keeper = createCommentKeeper({
    ...{ place, commentOpen, lineSelection, fileAsk, fileAskText, draft },
    ...{ setCommentOpen, setLineSelection, setFileAsk, setFileAskText, setDraft },
    view: () => ({ mode: "unstaged" }),
    commits: () => undefined,
    gapStates: new Map(),
    listedPaths: () => ["a.ts"],
    ctx: { t: (key: string) => key, toast: { show() {} } },
  } as unknown as Parameters<typeof createCommentKeeper>[0])
  return {
    keeper,
    selected: lineSelection,
    setPlace,
    write(lines: ReturnType<typeof diff>) {
      batch(() => {
        setLineSelection({ path: "a.ts", anchor: 2, focus: 2, lines })
        setCommentOpen(true)
        setDraft({ text: "Why?", to: "agent" })
      })
    },
    shown: () => ({
      line: commentOpen() ? lineSelection()?.anchor : undefined,
      text: commentOpen() ? draft.text : "",
      question: fileAsk(),
    }),
  }
}

const steps: Record<string, unknown> = {}
const [one, two] = [diff("first"), diff("second")]
async function mounted(run: (view: ReturnType<typeof panel>) => void) {
  await createRoot(async (dispose) => {
    const view = panel()
    await Bun.sleep(0)
    view.keeper.lines("a.ts", one)
    view.write(one)
    run(view)
    dispose()
  })
}
await mounted(({ keeper, setPlace, shown }) => {
  setPlace("two\n/two")
  keeper.lines("a.ts", two)
  steps.otherFolder = shown()
  // The other folder's diff is still up until this one's is read.
  setPlace("one\n/one")
  steps.back = shown()
  keeper.lines("a.ts", one)
  steps.read = shown()
})
await mounted(({ setPlace, shown }) => {
  setPlace("two\n/one")
  steps.sameFolder = shown()
  setPlace("one\n/one")
  steps.backInSameFolder = shown()
})
for (const arrived of [true, false])
  await mounted(({ keeper, selected, setPlace, shown }) => {
    const answer = keeper.send("a.ts", "agent", "Why?", selected())
    setPlace("two\n/one")
    setPlace("one\n/one")
    const name = arrived ? "posted" : "failed"
    steps[`${name}Before`] = shown()
    answer(arrived)
    steps[name] = shown()
  })
console.log(JSON.stringify(steps))
