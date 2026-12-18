const ui = require("@opencode/ui")
const { savedValue } = require("./stores")
const { installModelPicker } = require("./model-picker")
const { available, decode, createDraftOpener } = require("./draft-model")

/** @param {WindowContext} ctx */
function installAliases(ctx) {
  const { Store, Dialog, Models, Composer, System, Toast } = ctx.services
  const legacy = savedValue(Store, "settings", { modelPicker: false })
  const after = savedValue(Store, "afterCreate", { do: "alias" })
  if (legacy.Get().modelPicker) {
    if (after.Get().do === "alias") after.Set({ do: "picker" })
    legacy.Set({ modelPicker: false })
  }
  /** @type {StoreValue<{list:ModelAlias[]}>} */
  const aliases = savedValue(Store, "aliases", { list: [] })
  const remembered = savedValue(Store, "rememberAlias", { sidebar: "", popup: "" })
  const open = createDraftOpener(ctx, installModelPicker(ctx))
  const changed = ctx.CreateSignal()
  /** @type {{folder:Folder,source:"popup"|"sidebar",remember:boolean}|undefined} */
  let pending
  const list = () => aliases.Get().list
  /** @param {ModelAlias} alias */
  const describe = (alias) => [alias.providerID, alias.modelID, alias.variant].filter(Boolean).join(" · ")
  /** @param {ModelAlias} [original] */
  async function save(original) {
    const model = Composer.Model()
    if (!original && !model) {
      Toast.Error("Choose a model in the composer first.")
      return
    }
    const name = await Dialog.PromptAsync({
      title: original ? "Rename model alias" : "Save current model as alias",
      initial: original?.name || model?.name || "",
      confirmLabel: "Save",
    })
    if (!name?.trim()) return
    const current = list()
    if (current.some((a) => a.id !== original?.id && a.name.toLowerCase() === name.trim().toLowerCase())) {
      Toast.Error("An alias with that name already exists.")
      return
    }
    if (original) aliases.Set({ list: current.map((a) => (a.id === original.id ? { ...a, name: name.trim() } : a)) })
    else if (model)
      aliases.Set({
        list: [
          ...current,
          {
            id: System.RandomId(),
            name: name.trim(),
            modelID: model.modelId,
            providerID: model.providerId,
            variant: model.variant || "",
          },
        ],
      })
  }
  /** @param {ModelAlias} alias */
  async function remove(alias) {
    if (!(await Dialog.ConfirmAsync({ title: "Delete model alias?", body: alias.name, confirmLabel: "Delete" }))) return
    aliases.Set({ list: list().filter((a) => a.id !== alias.id) })
    const value = remembered.Get()
    const key = "alias:" + alias.id
    remembered.Set({
      sidebar: value.sidebar === key ? "" : value.sidebar,
      popup: value.popup === key ? "" : value.popup,
    })
  }
  /** @param {string} id @param {number} delta */
  function move(id, delta) {
    const rows = [...list()]
    const i = rows.findIndex((a) => a.id === id)
    if (i < 0 || !rows[i + delta]) return
    const [entry] = rows.splice(i, 1)
    rows.splice(i + delta, 0, entry)
    aliases.Set({ list: rows })
  }
  function manage() {
    const rows = list()
    return ui.frame({ pad: 14, gap: 10, w: "full", h: "full", scrollY: true }, [
      ui.text("Choose a model and reasoning level in the composer, then save them here.", {
        size: 13,
        color: "text-muted",
      }),
      ui.button({ key: "loom-save-model", text: "Save current model as alias", onPress: () => void save() }),
      ...rows.map((alias, i) =>
        ui.row({ gap: 6, w: "full", align: "center" }, [
          ui.col({ grow: 1, minW: 0 }, [
            ui.text(alias.name, { weight: "medium", truncate: true }),
            ui.text(describe(alias), { size: 12, color: "text-muted", truncate: true, help: describe(alias) }),
          ]),
          ui.button({ text: "↑", label: "Move up", size: "small", disabled: !i, onPress: () => move(alias.id, -1) }),
          ui.button({
            text: "↓",
            label: "Move down",
            size: "small",
            disabled: i === rows.length - 1,
            onPress: () => move(alias.id, 1),
          }),
          ui.button({ text: "Rename", size: "small", onPress: () => void save(alias) }),
          ui.button({ text: "Delete", size: "small", onPress: () => void remove(alias) }),
        ]),
      ),
      ui.button({
        text: "Ask again for both locations",
        disabled: !remembered.Get().sidebar && !remembered.Get().popup,
        onPress: () => remembered.Set({ sidebar: "", popup: "" }),
      }),
    ])
  }
  ctx.AddDialog({ id: "aliases", title: "Model aliases", size: "large", render: manage })
  const show = () => Dialog.Open("aliases")
  ctx.AddCommand({ id: "aliases", title: "Loom: Model aliases", run: show })
  ctx.AddSetting({
    id: "aliases",
    title: "Model aliases",
    render: () => ui.button({ text: "Manage", size: "small", onPress: show }),
  })
  ctx.AddSetting({
    id: "after-create",
    title: "After creating a session",
    render: () =>
      ui.select({
        label: "After creating a session",
        value: after.Get().do,
        options: [
          { value: "nothing", label: "Nothing" },
          { value: "picker", label: "Open OpenCode's model picker" },
          { value: "alias", label: "Pick a model alias" },
        ],
        onChange: ({ value }) => {
          if (value) after.Set({ do: value })
        },
      }),
  })
  /** @param {string} value */
  function pick(value) {
    if (!pending) return
    const choice = decode(value, list(), Models.List())
    if (!choice) return Toast.Error("That model is no longer available.")
    const { folder, source, remember } = pending
    pending = undefined
    remembered.Set({ ...remembered.Get(), [source]: remember ? value : "" })
    Dialog.Close()
    open(folder.path, choice)
  }
  function chooser() {
    changed.Version()
    const request = pending
    if (!request) return null
    const models = Models.List()
    return ui.frame({ w: "full", h: "full", pad: 14, gap: 8, scrollY: true }, [
      ui.text("New session in " + request.folder.name, {
        weight: "semibold",
        truncate: true,
        help: request.folder.path,
      }),
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.switch({
          key: "loom-remember",
          label: "Don't ask again",
          checked: request.remember,
          onChange: () => {
            request.remember = !request.remember
            changed.Fire()
          },
        }),
        ui.text("Don't ask again · " + (request.source === "sidebar" ? "Sidebar" : "New tab"), { size: 13 }),
      ]),
      ...list().map((alias) =>
        ui.button({
          key: "loom-alias-" + alias.id,
          text: alias.name + " · " + (available(alias, models) ? "" : "Unavailable: ") + describe(alias),
          w: "full",
          disabled: !available(alias, models),
          onPress: () => pick("alias:" + alias.id),
        }),
      ),
      ui.button({ key: "loom-default-model", text: "Default model", w: "full", onPress: () => pick("default") }),
      ui.button({ key: "loom-other-model", text: "Other model", w: "full", onPress: () => pick("picker") }),
    ])
  }
  ctx.AddDialog({
    id: "choose-alias",
    title: "Pick a model alias",
    size: "medium",
    render: chooser,
    onDismiss: () => {
      pending = undefined
    },
  })
  /** @param {Folder} folder @param {boolean} popup @param {boolean} [ask] */
  function start(folder, popup, ask = false) {
    const source = popup ? "popup" : "sidebar"
    const mode = after.Get().do
    if (popup) Dialog.Close()
    if (mode === "alias" && list().length) {
      const saved = decode(remembered.Get()[source], list(), Models.List())
      if (ask || !saved) {
        pending = { folder, source, remember: !!saved }
        Dialog.Open("choose-alias")
        return
      }
      open(folder.path, saved)
    } else open(folder.path, mode === "picker" ? "picker" : "default")
  }
  return { start, show, remembered: () => after.Get().do === "alias" && !!remembered.Get().popup && !!list().length }
}
module.exports = { installAliases }
