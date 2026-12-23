import { expect, test } from "bun:test"
import { createExplainAndPatch } from "../../src/changes-panel/view/explain"
import { UNCONFIRMED_POST } from "../../src/github/unconfirmed"
import { NotSent } from "../../src/changes-panel/not-sent"
import type { ChangedFile } from "../../src/rpc/git-types"

const file = { path: "a.ts" } as ChangedFile

/** Posts a line comment. Answers what the person sees and whether the text is kept. */
async function post(answer: () => Promise<unknown>) {
  const toasts: string[] = []
  const failures: string[] = []
  let kept: boolean | undefined
  const { postPrComment } = createExplainAndPatch({
    clearLineSelection() {},
    commentKeeper: { send: () => (arrived: boolean) => void (kept = !arrived) },
    ctx: { t: (key: string) => key, toast: { show: ({ title }: { title: string }) => void toasts.push(title) } },
    deps: { rpc: () => ({ githubCommentLines: answer }) },
    failureStart: () => ({ directory: "/one", at: 0, state: undefined }),
    prCommentTarget: () => ({ repo: "example/demo", number: 17, commitId: "a".repeat(40) }),
    pullRequest: () => undefined,
    selectionFor: () => undefined,
    showFailure: (title: string) => void failures.push(title),
  } as unknown as Parameters<typeof createExplainAndPatch>[0])
  const posted = await postPrComment(file, "Text", { line: 3, side: "RIGHT" })
  return { posted, kept, toasts, failures }
}

test("a line comment GitHub may have taken keeps its text and isn't called failed", async () => {
  const unknown = { posted: false, kept: true, toasts: ["changes.prPostUnconfirmed"], failures: [] }
  expect(await post(async () => ({ ok: false, output: UNCONFIRMED_POST }))).toEqual(unknown)
  expect(await post(() => Promise.reject(new Error("The app did not respond in time.")))).toEqual(unknown)
})

test("a line comment GitHub refused is a failure", async () => {
  expect(await post(async () => ({ ok: false, output: "HTTP 422" }))).toEqual({
    posted: false,
    kept: true,
    toasts: [],
    failures: ["changes.prPostFailed"],
  })
})

test("a line comment that never left the panel is a failure", async () => {
  const { toasts, failures } = await post(() => Promise.reject(new NotSent("Changes is unavailable.")))
  expect({ toasts, failures }).toEqual({ toasts: [], failures: ["changes.prPostFailed"] })
})
