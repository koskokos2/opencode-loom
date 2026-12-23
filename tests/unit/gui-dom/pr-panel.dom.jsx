import { afterEach, beforeEach, expect, test } from "bun:test"
import { createSignal, Show } from "solid-js"
import { createPrPanel } from "../../../src/pr-panel"
import { prCache } from "../../../src/pr-panel/cache"
import { readRevision } from "../../../src/pr-panel/revisions"
import { context, show, ui as plain } from "./support"

const button = (props) => (
  <button
    aria-label={props.label}
    disabled={props.disabled}
    data-busy={props.busy ? "" : undefined}
    onClick={(event) => props.onClick?.(event)}
  >
    {props.children}
  </button>
)
const comment = (id, author = "me") => ({
  id,
  author,
  body: `Body of ${id}`,
  url: `https://github.com/${id}`,
  created: 1,
  canEdit: author === "me",
  canDelete: author === "me",
})
const thread = (id) => ({
  id,
  path: "a.ts",
  line: 1,
  resolved: false,
  replyTo: 7,
  diffHunk: "",
  comments: [comment(`${id}-first`, "reviewer")],
})
const details = (number) => ({
  id: `PR_${number}`,
  repo: "example/demo",
  number,
  title: `Change ${number}`,
  url: "",
  description: "",
  headSha: "a".repeat(40),
  branch: "topic",
  base: "main",
  state: "OPEN",
  author: "me",
  viewer: "me",
  viewerIsAuthor: true,
  review: "",
  checks: "",
  mergeState: "CLEAN",
  mergeable: "MERGEABLE",
  additions: 1,
  deletions: 1,
  created: 1,
  updated: 1,
  reviewers: [],
  checkItems: [],
  threads: [thread(`T${number}a`), thread(`T${number}b`)],
  conversation: [comment(`C${number}a`), comment(`C${number}b`)],
})

let number = 0
let github, sent, answer, toasts, dispose, views, targets, reads, props, setProps, mounted, setMounted
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
beforeEach(async () => {
  number += 10
  prCache.clear()
  github = { [number]: details(number), [number + 1]: details(number + 1) }
  targets = { one: number, two: number + 1, same: number, none: undefined }
  sent = []
  toasts = []
  answer = async () => ({ ok: true, output: "" })
  reads = async (pr) => ({ status: "ok", pr: structuredClone(github[pr.number]) })
  views = new Map()
  ;[props, setProps] = createSignal("one")
  ;[mounted, setMounted] = createSignal(true)
  const write = (method) => (input) => {
    sent.push([method, input])
    return answer(method, input)
  }
  const rpc = {
    githubReplyThread: write("reply"),
    githubCommentPullRequest: write("comment"),
    githubEditComment: write("edit"),
    githubDeleteComment: write("delete"),
    githubResolveThread: write("resolve"),
    githubApprovePullRequest: write("approve"),
    githubUpdateBranch: write("update"),
    githubMarkReady: write("ready"),
    githubFolderRepos: async () => ({ repos: {} }),
  }
  const ctx = context({
    id: "loom",
    plural: (key) => key,
    toast: { show: (toast) => toasts.push(toast) },
    dialogs: { confirm: async () => true },
    sessions: { current: () => undefined },
    screen: { current: () => undefined },
    ui: { ...plain, Button: button, IconButton: button, Markdown: (item) => <div>{item.text}</div> },
  })
  const target = (session) => (targets[session] ? { repo: "example/demo", number: targets[session] } : undefined)
  const panel = createPrPanel(ctx, {
    PolishField: (item) => <div>{item.children}</div>,
    rpc: () => rpc,
    readPullRequest: (pr) => reads(pr),
    targetOf: target,
    views: { get: (key) => views.get(key), set: (key, view) => views.set(key, view) },
    branchOf: () => "topic",
    gitStateOf: () => undefined,
    snapshot: () => undefined,
    mergeMethodOf: () => undefined,
    updateMethodOf: () => undefined,
    seenReady: () => true,
    seenOf: () => ({ at: 5, known: [] }),
    setSeen: () => {},
    convoReadOf: () => [],
    changeConvoRead: () => {},
    convoReady: () => true,
    setConvoUnread: () => {},
    setConvoLatest: () => {},
    filesRail: { shown: () => false, set: () => {} },
    icons: {},
  })
  dispose = show(() => (
    <Show when={mounted()}>
      <panel.View sessionID={props()} directory="/work" />
    </Show>
  ))
  await settle()
})
afterEach(() => dispose())

const all = (selector) => [...document.querySelectorAll(selector)]
const named = (text, index = 0) => all("button").filter((item) => item.textContent.trim().startsWith(text))[index]
const press = async (element) => {
  element.click()
  await settle()
}
const boxes = () => all("textarea").map((item) => item.value)
const type = async (value) => {
  const box = document.querySelector("textarea")
  box.value = value
  box.dispatchEvent(new Event("input", { bubbles: true }))
  await settle()
}
const go = async (session) => {
  setProps(session)
  await settle()
}
const reopenTab = async () => {
  setMounted(false)
  await settle()
  setMounted(true)
  await settle()
}
const conversation = () => press(all('[role="tab"]')[1])
const pencil = (index) => press(all('[aria-label="pr.editComment"]')[index])

test("a half-written reply survives sessions, tabs, Cancel and another reply, only on its own thread", async () => {
  await press(named("pr.replyShort"))
  expect(document.activeElement.tagName).toBe("TEXTAREA")
  await type("First thread")
  await go("two")
  expect(boxes()).toEqual([])
  document.activeElement.blur()
  await go("one")
  expect(boxes()).toEqual(["First thread"])
  expect(document.activeElement.tagName).not.toBe("TEXTAREA")
  await reopenTab()
  expect(boxes()).toEqual(["First thread"])
  await go("same")
  expect(boxes()).toEqual([])
  await go("one")
  await press(named("pr.replyShort", 1))
  expect(boxes()).toEqual([""])
  await type("Second thread")
  await press(named("pr.cancel"))
  await press(named("pr.replyShort"))
  expect(boxes()).toEqual(["First thread"])
  await press(named("pr.postReply"))
  expect(sent).toMatchObject([["reply", { number, body: "First thread" }]])
  expect(boxes()).toEqual([])
  await press(named("pr.replyShort"))
  expect(boxes()).toEqual([""])
  await press(named("pr.replyShort", 1))
  expect(boxes()).toEqual(["Second thread"])
})

test("a comment stays through Escape and a failed post, and goes once posted or emptied", async () => {
  await conversation()
  await press(named("pr.addComment"))
  await type("My comment")
  document
    .querySelector("textarea")
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  await settle()
  expect(boxes()).toEqual([])
  await press(named("pr.addComment"))
  expect(boxes()).toEqual(["My comment"])
  for (const reply of [
    async () => ({ ok: false, output: "Refused" }),
    async () => {
      throw new Error("Connection closed")
    },
  ]) {
    answer = reply
    await press(named("pr.postComment"))
    await go("two")
    await go("one")
    expect(boxes()).toEqual(["My comment"])
  }
  await type("")
  await go("two")
  await go("one")
  expect(boxes()).toEqual([])
  await press(named("pr.addComment"))
  expect(boxes()).toEqual([""])
})

test("a comment that finishes posting leaves what is being written on another PR", async () => {
  await conversation()
  await press(named("pr.addComment"))
  await type("For the first")
  const slow = Promise.withResolvers()
  answer = () => slow.promise
  await press(named("pr.postComment"))
  await go("two")
  await conversation()
  await press(named("pr.addComment"))
  await type("For the second")
  expect(document.querySelector("textarea").disabled).toBe(false)
  // Coming back meanwhile can't send it twice.
  await go("one")
  expect(boxes()).toEqual(["For the first"])
  expect(document.querySelector("textarea").disabled).toBe(true)
  await press(named("pr.postComment"))
  await go("two")
  slow.resolve({ ok: true, output: "" })
  await settle()
  expect(boxes()).toEqual(["For the second"])
  expect(sent).toHaveLength(1)
  await go("one")
  expect(boxes()).toEqual([])
})

test("an edit is kept for its comment, and not saved over someone else's change", async () => {
  await conversation()
  await pencil(0)
  await type("My edit")
  await pencil(0)
  expect(boxes()).toEqual([`Body of C${number}b`])
  await press(named("pr.cancel"))
  await pencil(0)
  expect(boxes()).toEqual(["My edit"])
  github[number].conversation[0].body = "Changed elsewhere"
  await go("two")
  await go("one")
  expect(boxes()).toEqual(["My edit"])
  expect(document.body.textContent).toContain("pr.editOutdated")
  expect(named("pr.saveComment").disabled).toBe(true)
  document
    .querySelector("textarea")
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }))
  await settle()
  expect(sent).toEqual([])
  await press(named("pr.discardEdit"))
  expect(boxes()).toEqual(["Changed elsewhere"])
  await type("Mine again")
  await press(named("pr.saveComment"))
  expect(sent).toMatchObject([["edit", { id: `C${number}a`, body: "Mine again", expected: "Changed elsewhere" }]])
  expect(boxes()).toEqual([])
})

test("an edit box nothing was typed in follows the comment", async () => {
  await conversation()
  await pencil(0)
  github[number].conversation[0].body = "Changed elsewhere"
  await press(all('[aria-label="prs.refresh"]')[0])
  expect(boxes()).toEqual(["Changed elsewhere"])
  expect(document.body.textContent).not.toContain("pr.editOutdated")
})

test("only the last thirty drafts are kept", async () => {
  github[number].threads = Array.from({ length: 32 }, (_, i) => thread(`many${i}`))
  await press(all('[aria-label="prs.refresh"]')[0])
  for (let i = 0; i < 32; i++) {
    await press(named("pr.replyShort", i))
    await type(`Reply ${i}`)
  }
  const kept = []
  for (const i of [0, 1, 2, 31]) {
    await press(named("pr.replyShort", i))
    if (!boxes().length) await press(named("pr.replyShort", i))
    kept.push(boxes()[0])
  }
  expect(kept.slice(0, 2)).toEqual(["", ""])
  expect(kept.at(-1)).toBe("Reply 31")
})

test("a PR that loads after its session left isn't shown in a session without one", async () => {
  const slow = Promise.withResolvers()
  reads = () => slow.promise
  prCache.clear()
  await go("two")
  await go("none")
  slow.resolve({ status: "ok", pr: structuredClone(github[number + 1]) })
  await settle()
  expect(document.body.textContent).not.toContain(`Change ${number + 1}`)
})

const reviewable = (...numbers) => {
  for (const each of numbers) {
    Object.assign(github[each], { author: "someone", viewerIsAuthor: false, viewerReview: "" })
    readRevision(github[each])
  }
}
const approveButton = () => document.querySelector(".wpr-approve")
const refreshed = () => press(all('[aria-label="prs.refresh"]')[0])

test("Approve is busy only on its own PR, and still busy on coming back", async () => {
  reviewable(number, number + 1)
  await refreshed()
  const slow = Promise.withResolvers()
  answer = () => slow.promise
  await press(approveButton())
  expect(approveButton().disabled).toBe(true)
  await go("two")
  expect(approveButton().disabled).toBe(false)
  await go("one")
  expect(approveButton().disabled).toBe(true)
  await reopenTab()
  expect(approveButton().getAttribute("aria-busy")).toBe("true")
  await press(approveButton())
  expect(sent).toHaveLength(1)
  // The panel it was pressed in is gone, so this one reads the result.
  github[number].viewerReview = "APPROVED"
  slow.resolve({ ok: true, output: "" })
  await settle()
  expect(approveButton()).toBeNull()
})

test("an action that fails after you left frees its own PR's button only", async () => {
  reviewable(number, number + 1)
  await refreshed()
  const waits = [Promise.withResolvers(), Promise.withResolvers()]
  answer = () => waits[sent.length - 1].promise
  await press(approveButton())
  await go("two")
  await press(approveButton())
  expect(sent.map(([, input]) => input.number)).toEqual([number, number + 1])
  waits[0].reject(new Error("Connection closed"))
  await settle()
  expect(approveButton().disabled).toBe(true)
  await go("one")
  expect(approveButton().disabled).toBe(false)
  waits[1].resolve({ ok: false, output: "Refused" })
  await settle()
})

test("a comment being deleted can't be deleted twice after the tab was reopened", async () => {
  await conversation()
  const slow = Promise.withResolvers()
  answer = () => slow.promise
  const bin = () => all('[aria-label="pr.deleteComment"]')
  await press(bin()[0])
  await reopenTab()
  if (!bin().length) await conversation()
  expect(bin().map((item) => item.disabled)).toEqual([true, false])
  slow.resolve({ ok: true, output: "" })
  await settle()
})

test("your reply isn't new when you left the PR while it was posting", async () => {
  await press(named("pr.replyShort"))
  await type("Done")
  const slow = Promise.withResolvers()
  answer = () => slow.promise
  await press(named("pr.postReply"))
  await go("two")
  github[number].threads[0].comments.push({ ...comment("mine"), body: "Done", created: 10 })
  slow.resolve({ ok: true, output: "" })
  await settle()
  await go("one")
  expect(document.body.textContent).toContain("Done")
  expect(document.body.textContent).not.toMatch(/pr\.new/)
  github[number].threads[1].comments.push({ ...comment("theirs", "reviewer"), created: 11 })
  await refreshed()
  expect(document.body.textContent).toMatch(/pr\.new/)
})
