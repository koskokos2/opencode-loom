const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")

/** @param {string} provider @param {string} model */
const key = (provider, model) => JSON.stringify([provider, model])

// Models.List is the host's catalog. Only use the local model response for
// reasoning options, which Desktop 2.6 omits from its catalog entries.
/** @param {unknown} value */
function reasoningOptions(value) {
  /** @type {Map<string,string[]>} */
  const choices = new Map()
  if (!value || typeof value !== "object" || !("data" in value) || !Array.isArray(value.data)) return choices
  for (const model of /** @type {unknown[]} */ (value.data)) {
    if (
      !model ||
      typeof model !== "object" ||
      !("providerID" in model) ||
      typeof model.providerID !== "string" ||
      !("id" in model) ||
      typeof model.id !== "string" ||
      !("variants" in model) ||
      !Array.isArray(model.variants)
    )
      continue
    const variants = /** @type {unknown[]} */ (model.variants)
    choices.set(
      key(model.providerID, model.id),
      variants.flatMap((v) =>
        v && typeof v === "object" && "id" in v && typeof v.id === "string" && v.id ? [v.id] : [],
      ),
    )
  }
  return choices
}

/** @param {WindowContext} ctx @param {StoreValue<{list:ModelAlias[]}>} aliases @param {()=>void} redraw */
function aliasEditor(ctx, aliases, redraw) {
  const modelList = scrollFades(ctx)
  const { Models, Composer, Server, System, Toast } = ctx.services
  const name = ctx.CreateEditor()
  const search = ctx.CreateEditor()
  /** @type {{original?:ModelAlias,provider:string,model:string,variant:string}|undefined} */
  let draft
  let options = reasoningOptions(undefined)
  let loading = false
  function clear() {
    draft = undefined
    options.clear()
    loading = false
  }
  ctx.Disposing.Connect(clear)
  function cancel() {
    clear()
    redraw()
  }
  /** @param {ModelAlias} [original] */
  async function edit(original) {
    const model = Composer.Model()
    const next = {
      original,
      provider: original?.providerID ?? model?.providerId ?? "",
      model: original?.modelID ?? model?.modelId ?? "",
      variant: original?.variant ?? model?.variant ?? "",
    }
    draft = next
    name.SetText(original?.name || "")
    search.SetText("")
    loading = Server.IsLive()
    redraw()
    task.defer(() => {
      if (draft === next) name.Focus()
    })
    if (!loading) return
    try {
      const reply = await Server.RequestAsync("GET", "/api/model", undefined, { server: "local" })
      if (draft === next && reply.ok) options = reasoningOptions(reply.json)
    } catch {
      // Keep the saved variant when the catalog cannot be reached.
    } finally {
      if (draft === next) {
        loading = false
        redraw()
      }
    }
  }
  function save() {
    if (!draft || loading || !name.Text().trim()) return
    const { original, provider, model, variant } = draft
    if (!Models.List().some((m) => m.providerId === provider && m.modelId === model))
      return Toast.Error("Choose an available model.")
    const list = aliases.Get().list
    if (original && JSON.stringify(list.find((a) => a.id === original.id)) !== JSON.stringify(original))
      return Toast.Error("This alias changed in another window. Reopen it to edit.")
    const label = name.Text().trim()
    if (list.some((a) => a.id !== original?.id && a.name.toLowerCase() === label.toLowerCase()))
      return Toast.Error("An alias with that name already exists.")
    const next = { id: original?.id || System.RandomId(), name: label, providerID: provider, modelID: model, variant }
    aliases.Set({ list: original ? list.map((a) => (a.id === original.id ? next : a)) : [...list, next] })
    cancel()
  }
  function render() {
    const current = draft
    if (!current) return
    const query = search.Text().trim().toLowerCase()
    const catalog = Models.List()
    const chosen = catalog.find((m) => m.providerId === current.provider && m.modelId === current.model)
    const rows = catalog.filter((m) =>
      [m.name, m.providerName, m.providerId, m.modelId].join(" ").toLowerCase().includes(query),
    )
    const selected = key(current.provider, current.model)
    const variants = options.get(selected) || []
    const values = Array.from(new Set(["", ...variants, current.variant]))
    return ui.col({ w: "full", h: "full", pad: 16, gap: 8 }, [
      ui.text(current.original ? "Edit alias" : "New model alias", { weight: "semibold", size: 16 }),
      ui.text("Name", { size: 13 }),
      ui.field({ key: "loom-alias-name", editor: name, placeholder: "Review, Coding…", w: "full", onSubmit: save }),
      ui.text("Model", { size: 13 }),
      ui.field({
        key: "loom-model-search",
        editor: search,
        placeholder: "Search models",
        clearable: !!query,
        w: "full",
      }),
      rows.length
        ? modelList.list({
            key: "loom-alias-models",
            count: rows.length,
            w: "full",
            grow: 1,
            minH: 0,
            estimatedRowHeight: 32,
            version: JSON.stringify([query, selected, rows.length]),
            rowKey: (i) => "loom-model-choice-" + key(rows[i].providerId, rows[i].modelId),
            renderRow: (i) => {
              const m = rows[i]
              const id = key(m.providerId, m.modelId)
              return ui.row(
                {
                  role: "button",
                  focusable: true,
                  selected: id === selected,
                  label: m.name,
                  w: "full",
                  h: 32,
                  px: 8,
                  gap: 6,
                  align: "center",
                  radius: 6,
                  hover: "surface-hover",
                  onPress: () => {
                    if (id === selected) return
                    current.provider = m.providerId
                    current.model = m.modelId
                    current.variant = ""
                    redraw()
                  },
                },
                [
                  id === selected ? ui.icon("check", { size: 14 }) : ui.box({ w: 14 }, []),
                  ui.text(m.name, { grow: 1, minW: 0, truncate: true, size: 13 }),
                  ui.text(m.providerName || m.providerId, { size: 12, color: "text-muted", truncate: true, minW: 0 }),
                ],
              )
            },
          })
        : ui.text("No matching models", { size: 13, grow: 1, color: "text-muted" }),
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.text(chosen?.name || "Choose a model", { size: 13, minW: 0, grow: 1, truncate: true }),
        ...(loading
          ? [ui.loader({ size: 14 })]
          : values.length > 1
            ? [
                ui.text("Reasoning", { size: 13 }),
                ui.select({
                  key: "loom-alias-reasoning",
                  label: "Reasoning",
                  value: current.variant,
                  options: values.map((value) => ({
                    value,
                    label: value ? value[0].toUpperCase() + value.slice(1) : "Default",
                  })),
                  onChange: ({ value }) => {
                    if (typeof value === "string" && values.includes(value)) {
                      current.variant = value
                      redraw()
                    }
                  },
                }),
              ]
            : []),
      ]),
      ui.row({ w: "full", gap: 6 }, [
        ui.box({ grow: 1 }, []),
        ui.button({ key: "loom-alias-cancel", text: "Cancel", variant: "ghost", onPress: cancel }),
        ui.button({
          key: "loom-alias-save",
          text: "Save",
          disabled: !chosen || !name.Text().trim() || loading,
          onPress: save,
        }),
      ]),
    ])
  }
  return { edit, clear, render }
}
module.exports = { aliasEditor, reasoningOptions }
