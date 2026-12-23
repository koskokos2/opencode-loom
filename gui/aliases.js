const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { savedValue } = require("./stores")
const { available, decode, createDraftOpener } = require("./draft-model")
const { aliasEditor } = require("./alias-editor")
const { addSetting } = require("./settings-page")
const { rowAt, rowCursor } = require("./picker-keys")
const { onLocalServer, readLocalModels } = require("./local-models")

/** @param {ModelAlias} alias */
const describe = (alias) => [alias.providerID, alias.modelID, alias.variant].filter(Boolean).join(" · ")

/** @param {{key:string,title:string,detail:string,disabled:boolean}} row @param {boolean} selected @param {()=>void} onPress */
function aliasRow(row, selected, onPress) {
  return ui.row(
    {
      key: row.key,
      label: row.title,
      role: "button",
      selected,
      focusable: !row.disabled,
      h: 32,
      align: "center",
      w: "full",
      gap: 6,
      px: 8,
      radius: 6,
      hover: "surface-hover",
      onPress: row.disabled ? undefined : onPress,
    },
    [
      ui.text(row.title, {
        size: 13,
        color: row.disabled ? "text-muted" : "text-strong",
        minW: 0,
        truncate: true,
      }),
      ui.box({ grow: 1 }, []),
      ui.text((row.disabled ? "Unavailable: " : "") + row.detail, {
        size: 12,
        color: "text-muted",
        truncate: true,
        minW: 0,
      }),
    ],
  )
}

/** @param {WindowContext} ctx */
function installAliases(ctx) {
  const manager = scrollFades(ctx)
  const picker = scrollFades(ctx, "surface-1")
  const { Store, Dialog, Models, Composer, Server, System, Toast } = ctx.services
  const legacy = savedValue(Store, "settings", { modelPicker: false })
  const after = savedValue(Store, "afterCreate", { do: "alias" })
  if (legacy.Get().modelPicker) {
    if (after.Get().do === "alias") after.Set({ do: "picker" })
    legacy.Set({ modelPicker: false })
  }
  /** @type {StoreValue<{list:ModelAlias[]}>} */
  const aliases = savedValue(Store, "aliases", { list: [] })
  const remembered = savedValue(Store, "rememberAlias", { sidebar: "", popup: "" })
  const open = createDraftOpener(ctx)
  const changed = ctx.CreateSignal()
  /** The alias step was dismissed after picking a folder in Sessions. */
  const cancelled = ctx.CreateSignal()
  const editor = aliasEditor(ctx, aliases, () => changed.Fire())
  const filter = ctx.CreateEditor()
  const cursor = rowCursor(() => System.Now())
  filter.Changed.Connect(cursor.reset)
  /** @type {{folder:Folder,source:"popup"|"sidebar",remember:boolean}|undefined} */
  let pending
  const list = () => aliases.Get().list
  // Desktop lists only the models of the server on screen, while a new session always opens on the local one. The
  // draft checks the model once its own server is showing. Until the server answers after a start, the list is empty
  // or holds only the models used last.
  const models = () => {
    const found = onLocalServer(ctx) && Server.IsLive() ? Models.List() : []
    return found.length
      ? found
      : list().map(({ providerID, modelID }) => ({ providerId: providerID, modelId: modelID }))
  }
  async function save() {
    const model = Composer.Model()
    if (!model) {
      Toast.Error("Choose a model in the composer first.")
      return
    }
    if (!onLocalServer(ctx)) {
      const found = await readLocalModels(ctx).catch(() => undefined)
      if (!found) return Toast.Error("Could not check the local server's models. Try again.")
      if (!found.models.some((m) => m.providerId === model.providerId && m.modelId === model.modelId))
        return Toast.Error("Your local server doesn't have this model. Use Add alias to choose one it has.")
    }
    const name = await Dialog.PromptAsync({
      title: "Save current model as alias",
      initial: model.name,
      confirmLabel: "Save",
    })
    if (!name?.trim()) return
    const current = list()
    if (current.some((a) => a.name.toLowerCase() === name.trim().toLowerCase())) {
      Toast.Error("An alias with that name already exists.")
      return
    }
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
    changed.Version()
    const editing = editor.render()
    if (editing) return editing
    const rows = list()
    return manager.frame({ key: "loom-alias-list", pad: 16, gap: 10, w: "full", h: "full", scrollY: true }, [
      ui.text("Model aliases", { size: 16, weight: "semibold" }),
      ui.text("Choose a model and reasoning level for new sessions.", {
        size: 13,
        color: "text-muted",
      }),
      ui.row({ gap: 8, w: "full", wrap: true }, [
        ui.button({ key: "loom-add-alias", text: "Add alias", icon: "plus", onPress: () => void editor.edit() }),
        ui.button({
          key: "loom-save-model",
          text: "Save current model as alias",
          variant: "ghost-muted",
          onPress: () => void save(),
        }),
      ]),
      ...(!rows.length ? [ui.text("No model aliases yet", { size: 13, color: "text-muted" })] : []),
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
          ui.button({
            key: "loom-edit-alias-" + alias.id,
            text: "Edit alias",
            size: "small",
            onPress: () => void editor.edit(alias),
          }),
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
  ctx.AddDialog({ id: "aliases", title: "Model aliases", size: "large", render: manage, onDismiss: editor.clear })
  const show = () => Dialog.Open("aliases")
  ctx.AddCommand({ id: "aliases", title: "Loom: Model aliases", run: show })
  addSetting(ctx, {
    id: "aliases",
    title: "Model aliases",
    render: () => ui.button({ text: "Manage", size: "small", onPress: show }),
  })
  addSetting(ctx, {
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
    const choice = decode(value, list(), models())
    if (!choice) return Toast.Error("That model is no longer available.")
    const { folder, source, remember } = pending
    pending = undefined
    remembered.Set({ ...remembered.Get(), [source]: remember ? value : "" })
    Dialog.Close()
    open(folder.path, choice)
  }
  function choices() {
    const found = models()
    const query = filter.Text().trim().toLowerCase()
    const rows = list().map((alias) => ({
      key: "loom-alias-" + alias.id,
      value: "alias:" + alias.id,
      title: alias.name,
      detail: describe(alias),
      disabled: !available(alias, found),
    }))
    rows.push(
      { key: "loom-default-model", value: "default", title: "Default model", detail: "", disabled: false },
      { key: "loom-other-model", value: "picker", title: "Other model", detail: "", disabled: false },
    )
    return rows.filter((row) => (row.title + " " + row.detail).toLowerCase().includes(query))
  }
  /** The rows that can be picked, with the cursor on one of them. Aliases also change in other windows. */
  function pickable() {
    const rows = choices().filter((row) => !row.disabled)
    cursor.place(rows.map((row) => row.key))
    return rows
  }
  filter.KeyPressed.Connect((key) => {
    if (!pending || !Dialog.IsOpen("choose-alias")) return
    const rows = pickable()
    if (key === "Enter") {
      const row = rowAt(rows, cursor.at())
      if (row && !cursor.unseen()) pick(row.value)
    } else if (rows.length) {
      cursor.move(
        key,
        rows.map((row) => row.key),
      )
      changed.Fire()
    }
  })
  function chooser() {
    changed.Version()
    const request = pending
    if (!request) return null
    const rows = choices()
    const current = rowAt(pickable(), cursor.at())
    const selected = rows.findIndex((row) => row.key === current?.key)
    return ui.frame({ w: "full", h: "full", pad: 16, gap: 8 }, [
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
      ui.field({
        key: "loom-alias-search",
        editor: filter,
        placeholder: "Search aliases",
        w: "full",
        clearable: !!filter.Text(),
        keys: ["ArrowUp", "ArrowDown", "Enter"],
      }),
      rows.length
        ? picker.list({
            key: "loom-alias-choices",
            w: "full",
            h: Math.min(8, rows.length) * 32,
            count: rows.length,
            estimatedRowHeight: 32,
            version: JSON.stringify([selected, rows]),
            rowKey: (i) => rows[i].key,
            scrollToIndex: selected < 0 ? undefined : selected,
            renderRow: (i) => {
              const row = rows[i]
              return aliasRow(row, i === selected, () => pick(row.value))
            },
          })
        : ui.text("No matching models", { size: 13, color: "text-muted" }),
    ])
  }
  ctx.AddDialog({
    id: "choose-alias",
    title: "Pick a model alias",
    size: "medium",
    render: chooser,
    onDismiss: () => {
      const fromPopup = pending?.source === "popup"
      pending = undefined
      if (fromPopup) cancelled.Fire()
    },
  })
  /** @param {Folder} folder @param {boolean} popup @param {boolean} [ask] */
  function start(folder, popup, ask = false) {
    const source = popup ? "popup" : "sidebar"
    const mode = after.Get().do
    if (popup) Dialog.Close()
    if (mode === "alias" && list().length) {
      const saved = decode(remembered.Get()[source], list(), models())
      if (ask || !saved) {
        filter.SetText("")
        cursor.reset()
        pending = { folder, source, remember: !!saved }
        Dialog.Open("choose-alias")
        task.defer(() => {
          if (Dialog.IsOpen("choose-alias")) filter.Focus()
        })
        return
      }
      open(folder.path, saved)
    } else open(folder.path, mode === "picker" ? "picker" : "default")
  }
  // A remembered choice skips the picker. Holding or Option-clicking brings it back.
  /** @param {"popup"|"sidebar"} source */
  const canAsk = (source) => after.Get().do === "alias" && !!remembered.Get()[source] && !!list().length
  return { start, show, canAsk, cancelled }
}
module.exports = { installAliases }
