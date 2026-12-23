import { afterEach, beforeEach, expect, test } from "bun:test"
import { asDesktop, find, host, loadGui, tasks, words } from "../support/native-host"

let timers
beforeEach(() => {
  timers = tasks()
})
afterEach(() => timers.restore())

/** The account dialog, answered by the next reply listed for each method. The last one repeats. */
function dialog(replies) {
  const app = host()
  app.ctx.services.System.Now = () => app.state.now
  app.state.now = 1000
  const calls = []
  const rpc = asDesktop(async (method) => {
    calls.push(method)
    const list = replies[method]
    return list.length > 1 ? list.shift() : list[0]
  })
  const store = (value) => ({ Get: () => value, Set() {} })
  const records = { reset() {}, teams: store({ hidden: [] }), enabled: store({ shown: true }) }
  loadGui("linear.js").installLinear(app.ctx, rpc, records)()
  const render = () => app.dialogs.get("linear").render()
  return { state: app.state, calls, find: (key) => find(render(), key), words: () => words(render()) }
}
const connected = { status: "connected", canSignIn: true, account: "Demo" }
const teams = { status: "ok", teams: [{ id: "t", name: "Demo team" }] }

test("the dialog waits for a Linear server that is still starting, then lists its teams", async () => {
  const view = dialog({
    linearAuth: [{ status: "pending" }, { status: "pending" }, connected],
    linearTeams: [{ status: "unavailable" }, teams],
  })
  await timers.settle()
  expect(view.words()).toContain("Demo team")
  expect(view.words()).toContain("Demo · connected")
  expect(view.find("loom-login").disabled).toBe(false)
  expect(view.calls.filter((name) => name === "linearTeams")).toHaveLength(2)
  expect(timers.waiting.size).toBe(0)
})

test("a Linear server that never starts ends the wait", async () => {
  const view = dialog({ linearAuth: [{ status: "pending", canSignIn: true }], linearTeams: [teams] })
  await timers.settle()
  await timers.settle()
  expect(view.calls).toHaveLength(11)
  expect(view.find("loom-login").disabled).toBe(false)
})

test("signing in loads the new account, and an expired sign-in can start again", async () => {
  const login = { status: "ok", attemptID: "one", mode: "code", url: "https://example.invalid/" }
  const replies = {
    linearAuth: [{ status: "needs_auth", canSignIn: true }, connected],
    linearTeams: [teams],
    linearSignIn: [login],
    linearSignInStatus: [{ status: "pending" }],
    linearSignInCancel: [{}],
  }
  const view = dialog(replies)
  await timers.settle()
  view.find("loom-login").onPress()
  await timers.settle()
  expect(view.find("loom-login-code")).toBeDefined()
  view.state.now += 600001
  await timers.settle()
  expect(view.words()).toContain("Sign-in expired. Start again.")
  expect(view.calls.at(-1)).toBe("linearSignInCancel")

  replies.linearSignInStatus = [{ status: "pending" }, { status: "complete" }]
  view.find("loom-login").onPress()
  await timers.settle()
  expect(view.words()).toContain("Demo team")
  expect(view.find("loom-login-code")).toBeUndefined()
})

test("Refresh spins alone and keeps the account and its teams on screen until the answer", async () => {
  const replies = { linearAuth: [connected], linearTeams: [teams] }
  const view = dialog(replies)
  await timers.settle()
  const answer = Promise.withResolvers()
  replies.linearAuth = [answer.promise]
  view.find("loom-login-refresh").onPress()
  expect(view.find("loom-login-refresh")).toMatchObject({ text: "Refresh", disabled: true })
  await timers.settle()
  expect(view.find("loom-login-refresh")).toMatchObject({ text: "Refresh", loading: true })
  expect(view.find("loom-login")).toMatchObject({ text: "Reconnect", disabled: true })
  expect(view.find("loom-login").loading).toBeUndefined()
  expect(view.words()).toContain("Demo team")
  answer.resolve({ status: "needs_auth", canSignIn: true })
  await timers.settle()
  expect(view.find("loom-login-refresh").disabled).toBe(false)
  expect(view.words()).not.toContain("Demo team")
})
