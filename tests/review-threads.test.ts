import { describe, expect, test } from "bun:test"
import { waitingForViewer } from "../src/review-threads"

const thread = (byViewer: boolean[], resolved = false) => ({
  resolved,
  comments: byViewer.map((mine) => ({ byViewer: mine })),
})

describe("review threads waiting for you", () => {
  test("on your PR, waits while someone else has the last word", () => {
    expect(waitingForViewer(thread([false]), true)).toBe(true)
    expect(waitingForViewer(thread([false, true]), true)).toBe(false)
    expect(waitingForViewer(thread([false, true, false]), true)).toBe(true)
  })

  test("on someone else's PR, waits only in threads you joined", () => {
    expect(waitingForViewer(thread([false, false]), false)).toBe(false)
    expect(waitingForViewer(thread([true, false]), false)).toBe(true)
    expect(waitingForViewer(thread([false, true, false]), false)).toBe(true)
    expect(waitingForViewer(thread([true]), false)).toBe(false)
  })

  test("a reply in your unsubmitted review isn't an answer yet", () => {
    const pendingReply = {
      resolved: false,
      comments: [{ byViewer: false }, { byViewer: true, pending: true }],
    }
    expect(waitingForViewer(pendingReply, true)).toBe(true)
    expect(waitingForViewer(pendingReply, false)).toBe(false)
  })

  test("resolved and empty threads never wait", () => {
    expect(waitingForViewer(thread([false], true), true)).toBe(false)
    expect(waitingForViewer(thread([]), true)).toBe(false)
  })
})
