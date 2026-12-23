import { afterEach, beforeEach, expect, test } from "bun:test"
import { asDesktop, find, host, loadGui, tasks, words } from "../support/native-host"

const saved = { id: "saved", name: "Fast", providerID: "home", modelID: "small", variant: "high" }
const replies = {
  "/api/model": {
    data: [
      { providerID: "home", id: "small", name: "Small (latest)", variants: [{ id: "high" }] },
      { providerID: "home", id: "large", name: "Large", variants: [] },
      { providerID: "home", id: "off", name: "Off", enabled: false },
      { providerID: "home", id: "old", name: "Old", status: "deprecated" },
    ],
  },
  "/api/provider": { data: [{ id: "home", name: "Home lab" }] },
}
const away = "Could not load the local server's models. Cancel and try again."

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

/** The alias manager in a window on another server, which has one model of its own. */
function manager({ server = "remote", list = [saved], answer = (path) => ({ ok: true, json: replies[path] }) } = {}) {
  const { installAliases } = loadGui("aliases.js")
  const app = host({ stores: { aliases: { list } } })
  const { services } = app.ctx
  const theirs = { providerId: "far", modelId: "big", name: "Big", variant: "max" }
  const errors = []
  const current = { server }
  services.Servers.Current = () => current.server
  services.Models.List = () => [theirs]
  services.Composer.Model = () => theirs
  services.Toast.Error = (message) => errors.push(message)
  services.Dialog.PromptAsync = async () => "Copied"
  services.Server.RequestAsync = asDesktop(async (_method, path, _body, options) => {
    expect(options).toEqual({ server: "local" })
    return answer(path)
  })
  installAliases(app.ctx).show()
  const view = () => app.dialogs.get("aliases").render()
  return {
    ...app,
    current,
    errors,
    view,
    list: () => services.Store.Value("aliases").Get().list,
    press: async (name) => {
      find(view(), name).onPress()
      await timers.settle()
    },
  }
}

test("a window on another server chooses aliases from the local server's models", async () => {
  const { view, press, list } = manager()
  await press("loom-edit-alias-saved")
  const shown = words(view())
  expect(shown).toContain("Small")
  expect(shown).toContain("Home lab")
  for (const absent of ["Big", "Off", "Old"]) expect(shown).not.toContain(absent)
  expect(find(view(), "loom-alias-reasoning").value).toBe("high")
  await press("loom-alias-save")
  expect(list()).toEqual([saved])

  // The composer's model is the other server's, so it isn't a start for a new alias.
  await press("loom-add-alias")
  expect(find(view(), "loom-alias-save").disabled).toBe(true)
  find(view(), "loom-alias-name").editor.SetText("Deep")
  await press("Large")
  await press("loom-alias-save")
  expect(list()).toEqual([saved, { id: "operation", name: "Deep", providerID: "home", modelID: "large", variant: "" }])
})

test("a saved alias survives when the local server's models can't be read", async () => {
  for (const answer of [() => ({ ok: false }), () => Promise.reject(new Error("Disconnected"))]) {
    const { view, press, list } = manager({ answer })
    find(view(), "loom-edit-alias-saved").onPress()
    expect(words(view())).toContain("Loading models")
    await timers.settle()
    expect(words(view())).toContain(away)
    expect(find(view(), "loom-alias-save").disabled).toBe(true)
    await press("loom-alias-cancel")
    expect(list()).toEqual([saved])
  }
})

test("provider names are optional", async () => {
  const { view, press } = manager({
    answer: (path) => (path === "/api/model" ? { ok: true, json: replies[path] } : Promise.reject(new Error())),
  })
  await press("loom-add-alias")
  expect(words(view())).toContain("Large")
  expect(words(view())).toContain("home")
})

test("on the local server the editor keeps Desktop's own list", async () => {
  const { view, press, current } = manager({ server: "local" })
  await press("loom-add-alias")
  expect(words(view())).toContain("Big")
  expect(words(view())).not.toContain("Large")
  // The window can move while the editor is open.
  current.server = "remote"
  expect(words(view())).toContain("Large")
  expect(words(view())).not.toContain("Big")
})

test("another server's composer model is saved as an alias only if the local server has it", async () => {
  const other = manager()
  await other.press("loom-save-model")
  expect(other.list()).toEqual([saved])
  expect(other.errors).toEqual(["Your local server doesn't have this model. Use Add alias to choose one it has."])

  const shared = manager({ answer: () => ({ ok: true, json: { data: [{ providerID: "far", id: "big" }] } }) })
  await shared.press("loom-save-model")
  expect(shared.list()[1]).toMatchObject({ name: "Copied", providerID: "far", modelID: "big", variant: "max" })

  const down = manager({ answer: () => ({ ok: false }) })
  await down.press("loom-save-model")
  expect(down.list()).toEqual([saved])
  expect(down.errors).toEqual(["Could not check the local server's models. Try again."])
})

test("a remembered alias is used before the server has answered after a restart", async () => {
  const { installAliases } = loadGui("aliases.js")
  const app = host({ stores: { aliases: { list: [saved] }, rememberAlias: { sidebar: "alias:saved", popup: "" } } })
  const { services } = app.ctx
  const remembered = services.Store.Value("rememberAlias")
  const { start } = installAliases(app.ctx)
  const folder = { path: "/work", name: "work" }
  const recent = [{ providerId: "home", modelId: "recent" }]
  for (const [live, list] of [
    [false, recent],
    [false, []],
    [true, []],
  ]) {
    app.state.live = live
    services.Models.List = () => list
    start(folder, false)
    expect(app.state.dialog).toBeUndefined()
  }
  expect(app.state.tabs).toHaveLength(3)
  expect(remembered.Get().sidebar).toBe("alias:saved")

  // Once the full list is there, a model that's gone asks again.
  services.Models.List = () => recent
  start(folder, false)
  expect(app.state.dialog).toBe("choose-alias")
})
