import { afterEach, beforeEach, expect, test } from "bun:test"
import { createSignal, Show } from "solid-js"
import { createPrPanel } from "../../../src/pr-panel"
import { prCache } from "../../../src/pr-panel/cache"
import { timed } from "../../../src/pr-panel/older-lists"
import { context, show, ui as plain } from "./support"

const PAGE = 50
const REFUSED = "The comment changed on GitHub. Refresh and try again."
const button = (props) => (
  <button aria-label={props.label} disabled={props.disabled} onClick={(event) => props.onClick?.(event)}>
    {props.children}
  </button>
)
const Markdown = (props) => (
  <div>
    {props.text}
    {props.text
      .split("\n")
      .filter((line) => line.startsWith("- ["))
      .map((line) => (
        <input type="checkbox" checked={line.includes("[x]")} />
      ))}
  </div>
)
const comment = (index, author = "bob") => ({
  id: `N${index}`,
  author,
  body: `Text ${index}.`,
  url: `https://github.com/example/demo/pull/1#issuecomment-${index}`,
  created: index + 1,
  canEdit: true,
  canDelete: author === "me",
})
const comments = (count, author) => Array.from({ length: count }, (_, index) => comment(index, author))

let number = 100
let github, sent, reads, hold, failing, toasts, dispose, session, setSession, mounted, setMounted
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
/** GitHub's answer for a PR: the newest fifty comments, and each thread's first and newest fifty. */
const answer = () => {
  const start = Math.max(0, github.conversation.length - PAGE)
  return structuredClone({
    ...github,
    conversation: github.conversation.slice(start),
    ...(start > 0 ? { conversationMore: { comments: github.conversation[start].id } } : {}),
    threads: github.threads.map((thread) => {
      const from = Math.max(1, thread.comments.length - PAGE)
      const earlier = from > 1 ? { earlier: { count: from - 1, cursor: thread.comments[from].id } } : {}
      return { ...thread, comments: [thread.comments[0], ...thread.comments.slice(from)], ...earlier }
    }),
  })
}
const before = (list, cursor) => {
  const end = list.findIndex((item) => item.id === cursor)
  const start = Math.max(0, end - PAGE)
  return { items: structuredClone(list.slice(start, end)), more: start > 0 ? list[start].id : undefined }
}
const find = (id) =>
  [...github.conversation, ...github.threads.flatMap((item) => item.comments)].find((c) => c.id === id)
beforeEach(async () => {
  number++
  prCache.clear()
  github = {
    id: `PR_${number}`,
    repo: "example/demo",
    number,
    title: "Change",
    url: "",
    description: "",
    headSha: "a".repeat(40),
    branch: "topic",
    base: "main",
    state: "OPEN",
    author: "me",
    viewer: "me",
    viewerIsAuthor: true,
    additions: 1,
    deletions: 1,
    reviewers: [],
    checkItems: [],
    threads: [],
    conversation: [],
  }
  sent = []
  reads = []
  toasts = []
  failing = false
  hold = undefined
  ;[session, setSession] = createSignal("one")
  ;[mounted, setMounted] = createSignal(true)
  const write = (name, act) => async (input) => {
    sent.push(name)
    await hold
    return act(input) ?? { ok: true, output: "" }
  }
  const change = (id, expected, body) => {
    const item = find(id)
    if (item.body !== expected) return { ok: false, output: REFUSED }
    item.body = body
  }
  const rpc = {
    githubOlderConversation: async ({ cursors }) => {
      reads.push("older")
      await hold
      if (failing) return { status: "error", message: "Offline" }
      const { items, more } = before(github.conversation, cursors.comments)
      return { status: "ok", conversation: items, ...(more ? { more: { comments: more } } : {}) }
    },
    githubEarlierThreadComments: async ({ threadId, cursor }) => {
      reads.push("earlier")
      await hold
      const { items, more } = before(github.threads.find((item) => item.id === threadId).comments, cursor)
      return { status: "ok", comments: more ? items : items.slice(1), cursor: more }
    },
    githubSetCommentTask: write("task", ({ id, index, checked, expected }) => {
      const lines = expected.split("\n")
      lines[index] = lines[index].replace(/\[.\]/, checked ? "[x]" : "[ ]")
      return change(id, expected, lines.join("\n"))
    }),
    githubEditComment: write("edit", ({ id, body, expected }) => change(id, expected, body)),
    githubDeleteComment: write("delete", ({ id }) => {
      github.conversation = github.conversation.filter((item) => item.id !== id)
    }),
    githubCommentPullRequest: write("comment", ({ body }) => {
      github.conversation.push({ ...comment(github.conversation.length, "me"), body })
    }),
    githubReplyThread: write("reply", () => {}),
    githubResolveThread: write("resolve", ({ threadId, resolved }) => {
      github.threads.find((item) => item.id === threadId).resolved = resolved
    }),
    githubFolderRepos: async () => ({ repos: {} }),
  }
  const ctx = context({
    id: "loom",
    plural: (key) => key,
    toast: { show: (toast) => toasts.push(toast) },
    dialogs: { confirm: async () => true },
    sessions: { current: () => undefined },
    screen: { current: () => undefined },
    ui: { ...plain, Button: button, IconButton: button, Markdown },
  })
  const panel = createPrPanel(ctx, {
    PolishField: (item) => <div>{item.children}</div>,
    rpc: () => rpc,
    readPullRequest: () =>
      timed(async () => {
        const read = answer()
        await opening
        if (failingRead) throw new Error("Offline")
        return { status: "ok", pr: read }
      }),
    targetOf: (id) => (id === "one" ? { repo: "example/demo", number } : undefined),
    views: { get: () => undefined, set: () => {} },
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
    setConvoUnread: (_, count) => (unread = count),
    setConvoLatest: () => {},
    filesRail: { shown: () => false, set: () => {} },
    icons: {},
  })
  opening = undefined
  failingRead = false
  dispose = show(() => (
    <Show when={mounted()}>
      <panel.View sessionID={session()} directory="/work" />
    </Show>
  ))
  await settle()
})
afterEach(() => dispose())
let opening, failingRead, unread

const all = (selector) => [...document.querySelectorAll(selector)]
const named = (text) => all("button").find((item) => item.textContent.trim().startsWith(text))
const press = async (element) => {
  element.click()
  await settle()
}
const type = async (value) => {
  const box = document.querySelector("textarea")
  box.value = value
  box.dispatchEvent(new Event("input", { bubbles: true }))
  await settle()
}
const refresh = () => press(all('[aria-label="prs.refresh"]')[0])
const tab = (index) => press(all('[role="tab"]')[index])
const rows = () => all(".wpr-convo-item")
const shows = (index) => document.body.textContent.includes(`Text ${index}.`)
const reopen = async () => {
  setMounted(false)
  await settle()
  setMounted(true)
  await settle()
}
const openOlder = async (count, author) => {
  github.conversation = comments(count, author)
  await refresh()
  await tab(1)
  await press(named("pr.loadOlder"))
}
const tick = async (index) => {
  const box = all("input[type=checkbox]")[index]
  box.checked = true
  box.dispatchEvent(new Event("change", { bubbles: true }))
  await settle()
}

test("new comments push none of the loaded ones out, and leave them where they are on screen", async () => {
  await openOlder(60)
  expect([rows().length, unread]).toEqual([60, 60])
  const [first, , , , , , , , , , pushed] = rows()
  for (let i = 60; i < 63; i++) github.conversation.push(comment(i))
  await refresh()
  expect([rows().length, unread]).toEqual([63, 63])
  expect(rows()[0]).toBe(first)
  expect(rows()[10]).toBe(pushed)
  await reopen()
  if (!rows().length) await tab(1)
  expect(rows()).toHaveLength(63)
})

test("more new comments than a page leave no gap, also when the older ones couldn't be read at first", async () => {
  await openOlder(60)
  for (let i = 60; i < 180; i++) github.conversation.push(comment(i))
  failing = true
  await refresh()
  expect(shows(0) && shows(59)).toBe(true)
  failing = false
  await refresh()
  expect([rows().length, unread]).toEqual([180, 180])
})

test("refreshing doesn't load ever more, and Load older goes on from there without repeats", async () => {
  await openOlder(300)
  expect(rows()).toHaveLength(100)
  for (let i = 300; i < 305; i++) {
    github.conversation.push(comment(i))
    await refresh()
  }
  expect([rows().length, unread]).toEqual([105, 105])
  reads.length = 0
  await refresh()
  expect(reads.length).toBeLessThanOrEqual(2)
  while (named("pr.loadOlder")) await press(named("pr.loadOlder"))
  expect(rows()).toHaveLength(305)
  expect(shows(0)).toBe(true)
})

test("leaving while older comments load doesn't stop them loading after coming back", async () => {
  github.conversation = comments(60)
  await refresh()
  await tab(1)
  const slow = Promise.withResolvers()
  hold = slow.promise
  await press(named("pr.loadOlder"))
  setSession("two")
  await settle()
  hold = undefined
  setSession("one")
  await settle()
  await tab(1)
  expect(rows()).toHaveLength(50)
  await press(named("pr.loadOlder"))
  expect(rows()).toHaveLength(60)
  slow.resolve()
  await settle()
  expect(rows()).toHaveLength(60)
  expect(toasts).toEqual([])
})

test("every box of an older checklist can be ticked", async () => {
  github.conversation = comments(60)
  github.conversation[2].body = "- [ ] one\n- [ ] two"
  await refresh()
  await tab(1)
  await press(named("pr.loadOlder"))
  await tick(0)
  await tick(1)
  expect(toasts).toEqual([])
  expect(github.conversation[2].body).toBe("- [x] one\n- [x] two")
  await reopen()
  if (!rows().length) await tab(1)
  expect(all("input[type=checkbox]").map((box) => box.checked)).toEqual([true, true])
})

test("an older comment changed elsewhere says so while it's being edited, and can be started again", async () => {
  await openOlder(60, "me")
  await press(all('[aria-label="pr.editComment"]')[1])
  await type("Mine")
  const box = document.querySelector("textarea")
  github.conversation[1].body = "Changed elsewhere"
  await press(named("pr.saveComment"))
  expect(document.querySelector("textarea")).toBe(box)
  expect(box.value).toBe("Mine")
  expect(document.body.textContent).toContain("pr.editOutdated")
  await press(named("pr.discardEdit"))
  expect(document.querySelector("textarea").value).toBe("Changed elsewhere")
  await type("Mine again")
  await press(named("pr.saveComment"))
  expect(github.conversation[1].body).toBe("Mine again")
  expect(document.querySelector("textarea")).toBeNull()
})

test("the later read of a comment is shown when a deletion brings it back while an older page loads", async () => {
  github.conversation = comments(100)
  await refresh()
  await tab(1)
  const slow = Promise.withResolvers()
  hold = slow.promise
  await press(named("pr.loadOlder"))
  hold = undefined
  github.conversation.splice(70, 1)
  github.conversation[49].body = "Edited elsewhere"
  await refresh()
  expect(document.body.textContent).toContain("Edited elsewhere")
  slow.resolve()
  await settle()
  await settle()
  expect(document.body.textContent).toContain("Edited elsewhere")
  expect(shows(49)).toBe(false)
  expect(rows()).toHaveLength(99)
})

test("an older page read after the PR was updates a comment that a deletion brought into the newest page", async () => {
  for (const place of ["conversation", "threads"]) {
    github.conversation = comments(100)
    github.threads = [longThread(100)]
    await refresh()
    await tab(place === "threads" ? 0 : 1)
    const list = place === "threads" ? github.threads[0].comments : github.conversation
    list.splice(70, 1)
    const own = Promise.withResolvers()
    const slow = Promise.withResolvers()
    opening = own.promise
    await refresh()
    opening = undefined
    list[49].body = "Edited elsewhere"
    hold = slow.promise
    await press(named(place === "threads" ? "pr.loadEarlierReplies" : "pr.loadOlder"))
    hold = undefined
    own.resolve()
    await settle()
    expect(document.body.textContent).not.toContain("Edited elsewhere")
    slow.resolve()
    await settle()
    await settle()
    expect(document.body.textContent).toContain("Edited elsewhere")
    expect(shows(49)).toBe(false)
  }
})

test("the box of a comment being edited stays when new ones push it off the page", async () => {
  github.conversation = comments(50, "me")
  await refresh()
  await tab(1)
  await press(all('[aria-label="pr.editComment"]')[0])
  await type("Mine")
  const box = document.querySelector("textarea")
  box.focus()
  for (let i = 50; i < 53; i++) github.conversation.push(comment(i))
  await refresh()
  expect(document.querySelector("textarea")).toBe(box)
  expect([box.value, document.activeElement === box, rows().length]).toEqual(["Mine", true, 53])
  for (let i = 53; i < 160; i++) github.conversation.push(comment(i))
  await refresh()
  expect(document.querySelector("textarea").value).toBe("Mine")
  expect(rows()).toHaveLength(160)
  await press(named("pr.saveComment"))
  expect(github.conversation[0].body).toBe("Mine")
})

test("pages loaded after a comment being edited left the newest one leave no gap", async () => {
  github.conversation = comments(170, "me")
  await refresh()
  await tab(1)
  await press(all('[aria-label="pr.editComment"]')[0])
  await type("Mine")
  github.conversation.push(comment(170))
  await refresh()
  while (named("pr.loadOlder")) await press(named("pr.loadOlder"))
  expect(rows()).toHaveLength(171)
})

test("a deleted comment goes, and the rest stay", async () => {
  await openOlder(60, "me")
  await press(all('[aria-label="pr.deleteComment"]')[30])
  expect(rows()).toHaveLength(59)
  await press(all('[aria-label="pr.deleteComment"]')[3])
  expect(rows()).toHaveLength(58)
  expect(shows(30) || shows(3)).toBe(false)
})

const longThread = (count) => ({
  id: `T${number}`,
  path: "a.ts",
  line: 1,
  resolved: false,
  replyTo: 7,
  diffHunk: "",
  comments: comments(count),
})
test("earlier replies stay through new ones, and their checklists keep working", async () => {
  github.threads = [longThread(80)]
  github.threads[0].comments[3].body = "- [ ] one\n- [ ] two"
  await refresh()
  await press(named("pr.loadEarlierReplies"))
  const shown = () => all(".wpr-comment")
  expect(shown()).toHaveLength(80)
  const third = shown()[2]
  github.threads[0].comments.push(comment(80), comment(81))
  await refresh()
  expect(shown()).toHaveLength(82)
  expect(shown()[2]).toBe(third)
  await tick(0)
  await tick(1)
  expect(github.threads[0].comments[3].body).toBe("- [x] one\n- [x] two")
})

test("the box of a reply being edited stays when new replies push it off the page", async () => {
  github.threads = [longThread(51)]
  github.threads[0].comments[1].author = "me"
  await refresh()
  await press(all('[aria-label="pr.editComment"]')[0])
  await type("Mine")
  const box = document.querySelector("textarea")
  github.threads[0].comments.push(comment(51), comment(52))
  await refresh()
  expect(document.querySelector("textarea")).toBe(box)
  expect(all(".wpr-comment")).toHaveLength(53)
})

const startReply = async () => {
  github.threads = [longThread(2)]
  await refresh()
  await press(named("pr.replyShort"))
  await type("Done")
}
test("Reply & resolve stops at a reply not seen yet, shows it and keeps the text", async () => {
  await startReply()
  github.threads[0].comments.push(comment(9))
  await press(named("pr.replyAndResolve"))
  expect(sent).toEqual([])
  expect(toasts).toMatchObject([{ title: "pr.replyNotSent", description: "pr.replyArrived" }])
  expect(shows(9)).toBe(true)
  expect(document.querySelector("textarea").value).toBe("Done")
  await press(named("pr.replyAndResolve"))
  expect(sent).toEqual(["reply", "resolve"])
})

test("Reply & resolve sends nothing when it can't check, or someone resolved the thread, and your own reply is fine", async () => {
  await startReply()
  failingRead = true
  await press(named("pr.replyAndResolve"))
  failingRead = false
  expect(toasts).toMatchObject([{ description: "Offline" }])
  expect(document.querySelector("textarea").value).toBe("Done")
  expect(named("pr.replyAndResolve").disabled).toBe(false)
  github.threads[0].comments.push(comment(9, "me"))
  const slow = Promise.withResolvers()
  opening = slow.promise
  await press(named("pr.replyAndResolve"))
  await press(named("pr.replyAndResolve"))
  slow.resolve()
  await settle()
  expect(sent).toEqual(["reply", "resolve"])
  github.threads[0].resolved = false
  await refresh()
  await press(named("pr.replyShort"))
  await type("Again")
  github.threads[0].resolved = true
  await press(named("pr.replyAndResolve"))
  expect(sent).toHaveLength(2)
  expect(toasts.at(-1).description).toBe("pr.threadChanged")
})

test("Resolve and Unresolve stop at a reply not seen yet or a failed check, then go through", async () => {
  github.threads = [longThread(2)]
  await refresh()
  const update = async (label, reply) => {
    sent.length = toasts.length = 0
    failingRead = true
    await press(named(label))
    failingRead = false
    expect([sent, toasts.at(-1).description]).toEqual([[], "Offline"])
    github.threads[0].comments.push(comment(reply))
    await press(named(label))
    expect([sent, toasts.at(-1).description]).toEqual([[], "pr.replyArrived"])
    expect(shows(reply)).toBe(true)
    await press(named(label))
    expect(sent).toEqual(["resolve"])
    expect(toasts).toHaveLength(2)
  }
  await update("pr.resolveShort", 8)
  expect(github.threads[0].resolved).toBe(true)
  await press(document.querySelector(".wpr-thread-collapse"))
  await update("pr.unresolveShort", 9)
  expect(github.threads[0].resolved).toBe(false)
})

test("a panel reopened while a comment is posting shows it once it's there", async () => {
  await tab(1)
  await press(named("pr.addComment"))
  await type("Posted late")
  const slow = Promise.withResolvers()
  hold = slow.promise
  await press(named("pr.postComment"))
  await reopen()
  await tab(1)
  expect(document.body.textContent).not.toContain("Posted late.")
  slow.resolve()
  await settle()
  await settle()
  expect(rows()).toHaveLength(1)
})

test("a write that lands before the reopened panel's first read is shown too", async () => {
  await tab(1)
  await press(named("pr.addComment"))
  await type("Posted late")
  const slow = Promise.withResolvers()
  hold = slow.promise
  await press(named("pr.postComment"))
  setMounted(false)
  prCache.clear()
  await settle()
  const first = Promise.withResolvers()
  opening = first.promise
  setMounted(true)
  await settle()
  opening = undefined
  slow.resolve()
  await settle()
  await settle()
  first.resolve()
  await settle()
  await tab(1)
  expect(rows()).toHaveLength(1)
})
