import { expect, test } from "bun:test"

const { historyPages } = require("../../gui/pr-history")
const { timed } = require("../../gui/generated/older-lists")

const PAGE = 50
const said = (index, author = "bob") => ({
  id: `c${index}`,
  author,
  body: `Text ${index}`,
  url: `https://github.com/example/demo/pull/17#issuecomment-${index}`,
  created: index + 1,
})
const many = (count) => Array.from({ length: count }, (_, index) => said(index))
const reply = (index) => ({ ...said(index), id: `r${index}` })
const replies = (count) => Array.from({ length: count }, (_, index) => reply(index))
const settle = () => new Promise((done) => setTimeout(done))
/** The older comments of a PR page, over a stand-in for GitHub that pages like it does. */
function pages() {
  const github = { conversation: [], thread: [reply(0)], failing: false }
  const env = { github, reads: [], editing: "", shown: undefined, open: true }
  const before = (list, cursor) => {
    const end = list.findIndex((item) => item.id === cursor)
    const start = Math.max(0, end - PAGE)
    return { items: structuredClone(list.slice(start, end)), more: start > 0 ? list[start].id : undefined }
  }
  const rpc = async (method, input) => {
    env.reads.push(method)
    await env.hold
    if (github.failing) return { status: "error", message: "Offline", comments: [] }
    if (method === "githubOlderConversation") {
      const { items, more } = before(github.conversation, input.cursors.comments)
      return { status: "ok", conversation: items, more: more && { comments: more } }
    }
    const { items, more } = before(github.thread, input.cursor)
    return { status: "ok", comments: more ? items : items.slice(1), cursor: more }
  }
  const history = historyPages(
    rpc,
    () => env.open,
    (pr) => (env.shown = pr),
    undefined,
    () => env.editing,
  )
  const latest = () => {
    const start = Math.max(0, github.conversation.length - PAGE)
    const from = Math.max(1, github.thread.length - PAGE)
    return structuredClone({
      id: "pr",
      viewer: "viewer",
      repo: "example/demo",
      number: 17,
      conversation: github.conversation.slice(start),
      conversationMore: start > 0 ? { comments: github.conversation[start].id } : undefined,
      threads: [
        {
          id: "thread",
          comments: [github.thread[0], ...github.thread.slice(from)],
          earlier: from > 1 ? { count: from - 1, cursor: github.thread[from].id } : undefined,
        },
      ],
    })
  }
  const refresh = async () => {
    env.shown = history.refresh(latest())
    await settle()
  }
  const comments = () => env.shown.conversation.map((item) => item.id)
  const shownReplies = () => env.shown.threads[0].comments.map((item) => item.id)
  return { env, github, history, latest, refresh, comments, shownReplies }
}
const ids = (list) => list.map((item) => item.id)

test("someone else's comment or reply keeps the older ones loaded, without reading them again", async () => {
  const { env, github, history, refresh, comments, shownReplies } = pages()
  github.conversation = many(170)
  github.thread = replies(170)
  await refresh()
  await history.older()
  await history.older("thread")
  expect([comments().length, shownReplies().length]).toEqual([100, 101])
  expect(env.shown.threads[0].earlier.count).toBe(69)
  env.reads.length = 0
  github.conversation.push(said(170), said(171))
  github.thread.push(reply(170))
  await refresh()
  expect(comments()).toEqual(ids(github.conversation.slice(70)))
  expect(shownReplies()).toEqual(["r0", ...ids(github.thread.slice(70))])
  expect(env.shown.threads[0].earlier.count).toBe(69)
  expect(env.reads).toEqual([])
  await history.older()
  await history.older()
  await history.older("thread")
  await history.older("thread")
  expect(comments()).toEqual(ids(github.conversation))
  expect(shownReplies()).toEqual(ids(github.thread))
  expect([env.shown.conversationMore, env.shown.threads[0].earlier]).toEqual([undefined, undefined])
})

test("more new comments than a page are filled in, once GitHub answers, and then nothing more is read", async () => {
  const { env, github, history, refresh, comments } = pages()
  github.conversation = many(100)
  await refresh()
  await history.older()
  for (let index = 100; index < 220; index++) github.conversation.push(said(index))
  github.failing = true
  env.reads.length = 0
  await refresh()
  expect(env.reads).toHaveLength(1)
  expect(comments()).toContain("c0")
  github.failing = false
  await refresh()
  expect(comments()).toEqual(ids(github.conversation))
  env.reads.length = 0
  await refresh()
  expect(env.reads).toEqual([])
})

test("a comment being edited stays when newer ones push it off the page, in the conversation and in a thread", async () => {
  const { env, github, history, refresh, comments, shownReplies } = pages()
  github.conversation = many(50)
  github.thread = replies(51)
  await refresh()
  env.editing = "c0"
  github.conversation.push(said(50))
  await refresh()
  expect(comments()).toEqual(ids(github.conversation))
  env.editing = "thread:r1"
  github.thread.push(reply(51), reply(52))
  await refresh()
  expect(shownReplies()).toEqual(ids(github.thread))
  for (let index = 51; index < 200; index++) github.conversation.push(said(index))
  env.editing = "c60"
  history.expire()
  await refresh()
  expect(comments()).toEqual(ids(github.conversation))
})

test("nobody's page grows while no comment is being edited", async () => {
  const { env, github, refresh, comments } = pages()
  github.conversation = many(60)
  await refresh()
  env.editing = "c59"
  github.conversation.push(said(60))
  await refresh()
  expect(comments()).toHaveLength(50)
  expect(env.reads).toEqual([])
})

test("a write reads the loaded comments again, and one deleted here or elsewhere goes for good", async () => {
  const { env, github, history, refresh, comments } = pages()
  github.conversation = many(100)
  await refresh()
  await history.older()
  env.shown.conversation = env.shown.conversation.filter((item) => item.id !== "c3" && item.id !== "c70")
  await refresh()
  expect(comments()).not.toContain("c3")
  github.conversation = github.conversation.filter((item) => !["c3", "c5", "c70"].includes(item.id))
  github.conversation[0].body = "Edited"
  history.expire()
  await refresh()
  expect(comments()).toEqual(ids(github.conversation))
  expect(env.shown.conversation[0].body).toBe("Edited")
})

test("older comments still loading when the account changes or the page closes are dropped", async () => {
  const { env, github, history, refresh, comments } = pages()
  github.conversation = many(100)
  await refresh()
  const slow = Promise.withResolvers()
  env.hold = slow.promise
  const loading = history.older()
  env.shown = history.refresh({ ...structuredClone(env.shown), viewer: "other" })
  slow.resolve()
  await loading
  expect(comments()).toHaveLength(50)
  expect(history.requests.size).toBe(0)
  env.open = false
  await history.older()
  expect(comments()).toHaveLength(50)
})

test("a page that can't be read says why and can be tried again", async () => {
  const { github, history, refresh, comments } = pages()
  github.conversation = many(100)
  await refresh()
  github.failing = true
  await history.older()
  expect(history.requests.get("")).toEqual({ loading: false, error: "Offline" })
  github.failing = false
  await history.older()
  expect(history.requests.get("").error).toBe("")
  expect(comments()).toHaveLength(100)
})

const later = async (env, act) => {
  const slow = Promise.withResolvers()
  env.hold = slow.promise
  const loading = act()
  env.hold = undefined
  return async () => {
    slow.resolve()
    await loading
    await settle()
  }
}
const bodyOf = (list, id) => list.find((item) => item.id === id)?.body

test("a comment shows the text of whichever read started last, though it's back in the newest page", async () => {
  for (const place of ["conversation", "thread"]) {
    const { env, github, history, latest, refresh } = pages()
    const [make, key, shown] =
      place === "thread"
        ? [replies, "thread", () => env.shown.threads[0].comments]
        : [many, "", () => env.shown.conversation]
    github[place] = make(100)
    await refresh()
    const id = github[place][49].id
    // Asked for first and answered last, after a deletion brought the comment back to the newest page.
    const finish = await later(env, () => history.older(key))
    github[place].splice(70, 1)
    github[place][49].body = "Edited"
    await refresh()
    expect(bodyOf(shown(), id)).toBe("Edited")
    await finish()
    expect(bodyOf(shown(), id)).toBe("Edited")
    // This time the PR's own read started before the edit, and the older page's after it.
    github[place].push(...make(110).slice(100))
    await refresh()
    const older = latest()
    github[place].splice(80, 1)
    const slow = await timed(async () => latest())
    const back = github[place][github[place].length - 50]
    back.body = "Edited again"
    history.expire()
    env.shown = history.refresh(await timed(async () => older))
    await settle()
    env.shown = history.refresh(slow)
    expect(bodyOf(shown(), back.id)).toBe("Edited again")
  }
})

test("a saved edit stays on screen when a page asked for before it arrives after it", async () => {
  const { env, github, history, refresh } = pages()
  github.conversation = many(100)
  await refresh()
  await history.older()
  github.conversation[3].body = "Changed elsewhere"
  history.expire()
  const finish = await later(env, refresh)
  env.shown.conversation[4].body = "Mine"
  await finish()
  expect(bodyOf(env.shown.conversation, "c3")).toBe("Changed elsewhere")
  expect(bodyOf(env.shown.conversation, "c4")).toBe("Mine")
})

test("one thread's replies load while another's are slow or fail, and the failed ones can be tried again", async () => {
  const reads = []
  const thread = (id) => ({
    id,
    comments: [reply(0), reply(9)].map((item) => ({ ...item, id: id + item.id })),
    earlier: { count: 1, cursor: id },
  })
  let shown
  const history = historyPages(
    (_, input) => new Promise((resolve, reject) => reads.push({ id: input.threadId, resolve, reject })),
    () => true,
    (pr) => (shown = pr),
  )
  shown = history.refresh({ id: "pr", conversation: [], threads: [thread("a"), thread("b")] })
  const first = history.older("a")
  const second = history.older("b")
  expect(reads.map((read) => read.id)).toEqual(["a", "b"])
  reads[1].resolve({ status: "ok", comments: [{ ...reply(5), id: "b5" }] })
  await second
  expect(shown.threads[1].comments).toHaveLength(3)
  reads[0].reject(new Error("Offline"))
  await first
  expect(history.requests.get("a")).toEqual({ loading: false, error: "Offline" })
  const again = history.older("a")
  expect(reads).toHaveLength(3)
  reads[2].resolve({ status: "ok", comments: [{ ...reply(5), id: "a5" }] })
  await again
  expect(shown.threads[0].comments).toHaveLength(3)
})

test("an older page read after the PR was updates a comment that a deletion brought into the newest page", async () => {
  for (const [place, make, key] of [
    ["conversation", many, ""],
    ["thread", replies, "thread"],
  ]) {
    const { env, github, history, latest, refresh } = pages()
    github[place] = make(100)
    await refresh()
    github[place].splice(70, 1)
    const own = await timed(async () => latest())
    github[place][49].body = "Edited"
    const finish = await later(env, () => history.older(key))
    env.shown = history.refresh(own)
    await finish()
    const list = key ? env.shown.threads[0].comments : env.shown.conversation
    expect(bodyOf(list, github[place][49].id)).toBe("Edited")
    expect(list).toHaveLength(99)
  }
})

test("no earlier reply is offered when only the thread's first comment, already on screen, is left", async () => {
  const { env, github, history, refresh } = pages()
  github.thread = replies(101)
  await refresh()
  expect(env.shown.threads[0].earlier.count).toBe(50)
  await history.older("thread")
  expect(env.shown.threads[0].comments).toHaveLength(101)
  expect(env.shown.threads[0].earlier).toBeUndefined()
})
