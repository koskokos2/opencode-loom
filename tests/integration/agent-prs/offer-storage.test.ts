import { afterEach, beforeEach, expect, test } from "bun:test"
import { fakeGh, resetGh } from "../../support/fake-gh"
import { memoryStorage, startPlugin, type AddedTool, type PluginHost } from "../../support/plugin-host"
import type { AgentPr } from "../../support/seams"
import { openPrs, prExistsRule, settle, waitFor } from "./helpers"

beforeEach(() => fakeGh([prExistsRule]))
afterEach(resetGh)

const show = (host: PluginHost, pullRequest: string, sessionID = "ses_a") =>
  (host.tools.find((item) => item.name === "show_pull_request") as AddedTool).execute({ pullRequest }, { sessionID })
const stored = (host: PluginHost, sessionID = "ses_a") =>
  ((host.storage.entries.get(`agent-pr/${sessionID}`) as { prs: AgentPr[] } | undefined)?.prs ?? []).map(
    (offer) => `${offer.repo}#${offer.number}`,
  )
const agentPrs = async (host: PluginHost, sessionIDs: string[]) =>
  ((await host.rpc.agentPrs({ sessionIDs })) as { prs: Record<string, AgentPr[]> }).prs

test("asking again for a pull request the session has moves it to the end and offers it again", async () => {
  const host = await startPlugin()
  await show(host, "acme/web#1")
  await show(host, "acme/web#2")
  await show(host, "Acme/Web#1")
  expect(stored(host)).toEqual(["acme/web#2", "Acme/Web#1"])
  expect(openPrs(host.events).map((offer) => offer.number)).toEqual([1, 2, 1])
})

test("keeps a session's twenty most recent offers", async () => {
  const host = await startPlugin()
  for (let number = 1; number <= 22; number++) await show(host, `acme/web#${number}`)
  const offers = stored(host)
  expect(offers).toHaveLength(20)
  expect(offers[0]).toBe("acme/web#3")
  expect(offers.at(-1)).toBe("acme/web#22")
})

test("returns the stored offers of the sessions asked for, leaving out those without any", async () => {
  const offer = { repo: "acme/web", number: 4, auto: true, at: 1_000 }
  const host = await startPlugin({
    storage: memoryStorage({ "agent-pr/ses_saved": { prs: [offer], at: 1_000 } }),
  })
  await show(host, "acme/api#9", "ses_live")
  const prs = await agentPrs(host, ["ses_saved", "ses_live", "ses_saved", "ses_empty"])
  expect(Object.keys(prs).sort()).toEqual(["ses_live", "ses_saved"])
  expect(prs.ses_saved).toEqual([offer])
  expect(prs.ses_live).toMatchObject([{ repo: "acme/api", number: 9, auto: false }])
})

test("reads at most a hundred sessions per request", async () => {
  const initial: Record<string, unknown> = {}
  const ids = Array.from({ length: 105 }, (_, i) => `ses_${i}`)
  for (const id of ids) initial[`agent-pr/${id}`] = { prs: [{ repo: "acme/web", number: 1, auto: true, at: 1 }], at: 1 }
  const host = await startPlugin({ storage: memoryStorage(initial) })
  expect(Object.keys(await agentPrs(host, ids))).toEqual(ids.slice(0, 100))
})

test("forgets the sessions with the oldest offers once more than two hundred have any", async () => {
  const initial: Record<string, unknown> = { "other/key": { at: 0 } }
  // Inserted newest first, so only the stored time tells which is oldest.
  for (let i = 199; i >= 1; i--) initial[`agent-pr/ses_${i}`] = { prs: [], at: i }
  const storage = memoryStorage(initial)
  const host = await startPlugin({ storage })
  const sessions = () => [...storage.entries.keys()].filter((key) => key.startsWith("agent-pr/"))
  await show(host, "acme/web#1", "ses_new")
  await settle()
  expect(sessions()).toHaveLength(200)
  await show(host, "acme/web#2", "ses_newer")
  await waitFor(() => sessions().length === 200)
  expect(storage.entries.has("agent-pr/ses_1")).toBe(false)
  expect(storage.entries.has("agent-pr/ses_2")).toBe(true)
  expect(storage.entries.has("agent-pr/ses_new")).toBe(true)
  expect(storage.entries.has("agent-pr/ses_newer")).toBe(true)
  expect(storage.entries.has("other/key")).toBe(true)
})
