import { expect, test } from "bun:test"
import { conversations } from "../../gui/pr-conversations"

test("Mark all read covers a conversation of any length, and saved marks stay bounded", () => {
  const saved = new Map()
  const Value = (name, initial) => {
    if (!saved.has(name)) {
      let value = initial
      let version = 0
      saved.set(name, {
        Changed: { Connect() {} },
        Version: () => version,
        Get: () => value,
        Set: (next) => {
          value = next
          version++
        },
      })
    }
    return saved.get(name)
  }
  const ctx = { services: { Store: { Value }, System: { Now: () => 100_000 } } }
  let undo
  ctx.services.Toast = { Show: ({ actions }) => (undo = actions[0].run) }
  const comments = conversations(ctx, () => {})
  const long = (number, count) => ({
    repo: "example/demo",
    number,
    viewer: "me",
    threads: [],
    conversation: Array.from({ length: count }, (_, i) => ({
      id: `${number}-${i}`,
      author: "a",
      body: "",
      created: i,
    })),
  })
  const pr = long(1, 450)
  comments.markAll(pr)
  expect(comments.unread(pr).size).toBe(0)
  comments.mark(pr, pr.conversation[0], true)
  expect(comments.unread(pr).size).toBe(0)
  comments.mark(pr, pr.conversation[7], false)
  expect([...comments.unread(pr)]).toEqual(["1-7"])
  comments.markAll(pr)
  undo()
  expect([...comments.unread(pr)]).toEqual(["1-7"])
  const later = [2, 3, 4].map((number) => long(number, 4000))
  for (const next of later) comments.markAll(next)
  const { list } = saved.get("convoRead").Get()
  expect(list.map((row) => row.read.length)).toEqual([4000, 4000])
  expect(comments.unread(later[2]).size).toBe(0)
})
