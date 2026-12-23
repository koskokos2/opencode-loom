import { afterEach, beforeEach, expect, test } from "bun:test"
import { host, loadGui, tasks } from "../support/native-host"

const { createDraftOpener } = loadGui("draft-model.js")

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

test("an alias waits for the draft it was picked for, and says so when nobody comes back in time", async () => {
  const { ctx } = host()
  const alias = (name) => ({ name, providerID: "local", modelID: name, variant: "" })
  const window = { now: 0, shown: "", models: {} }
  const errors = []
  const tabs = []
  Object.assign(ctx.services, {
    System: { Now: () => window.now },
    Tabs: {
      Open: ({ directory }) => {
        const id = directory.slice(1)
        if (!tabs.some((tab) => tab.id === id)) tabs.push({ id, directory, server: "local", kind: "draft" })
        return (window.shown = id)
      },
      List: () => tabs.map((tab) => ({ ...tab, active: tab.id === window.shown })),
    },
    Composer: {
      Active: () => true,
      Directory: () => "/" + window.shown,
      Model: () => window.models[window.shown],
      SetModel: (providerId, modelId) => (window.models[window.shown] = { providerId, modelId }),
    },
    Toast: { Error: (message) => errors.push(message) },
    Models: { List: () => ["one", "two", "three"].map((modelId) => ({ providerId: "local", modelId })) },
  })
  const open = createDraftOpener(ctx)
  open("/a", alias("one"))
  open("/b", alias("two"))
  await timers.settle()
  expect(window.models).toEqual({ b: { providerId: "local", modelId: "two" } })
  window.now = 59_000
  window.shown = "a"
  await timers.settle()
  expect(window.models.a).toEqual({ providerId: "local", modelId: "one" })
  expect([timers.waiting.size, errors]).toEqual([0, []])

  // The last choice for a draft counts, and one that was never seen again is reported once.
  open("/c", alias("one"))
  open("/c", alias("three"))
  window.shown = "a"
  await timers.settle()
  window.now += 61_000
  await timers.settle()
  expect(errors).toEqual(["Couldn't set the model for “three” because you left the draft."])
  window.shown = "c"
  await timers.settle()
  expect([timers.waiting.size, window.models.c]).toEqual([0, undefined])
})
