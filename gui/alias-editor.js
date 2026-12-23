const { statusLine } = require("./panel-state")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { onLocalServer, readLocalModels } = require("./local-models")

/** @param {string} provider @param {string} model */
const key = (provider, model) => JSON.stringify([provider, model])

// Desktop 2.6 omits these from its catalog entries.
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
  /** The local server's models, for when the window's own list is another server's.
   * @type {import("./local-models").LocalModel[]} */
  let local = []
  const catalog = () => (onLocalServer(ctx) ? Models.List() : local)
  const name = ctx.CreateEditor()
  const search = ctx.CreateEditor()
  /** @type {{original?:ModelAlias,provider:string,model:string,variant:string}|undefined} */
  let draft
  let options = reasoningOptions(undefined)
  let loading = false
  function clear() {
    draft = undefined
    options.clear()
    local = []
    loading = false
  }
  ctx.Disposing.Connect(clear)
  function cancel() {
    clear()
    redraw()
  }
  /** @param {ModelAlias} [original] */
  async function edit(original) {
    const here = onLocalServer(ctx)
    const model = here ? Composer.Model() : undefined
    const next = {
      original,
      provider: original?.providerID ?? model?.providerId ?? "",
      model: original?.modelID ?? model?.modelId ?? "",
      variant: original?.variant ?? model?.variant ?? "",
    }
    draft = next
    local = []
    name.SetText(original?.name || "")
    search.SetText("")
    loading = !here || Server.IsLive()
    redraw()
    task.defer(() => {
      if (draft === next) name.Focus()
    })
    if (!loading) return
    try {
      const { models, reply } = await readLocalModels(ctx)
      if (draft !== next) return
      options = reasoningOptions(reply)
      local = models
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
    if (!catalog().some((m) => m.providerId === provider && m.modelId === model))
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
    const models = catalog()
    const chosen = models.find((m) => m.providerId === current.provider && m.modelId === current.model)
    const rows = models.filter((m) =>
      [m.name, m.providerName, m.providerId, m.modelId].join(" ").toLowerCase().includes(query),
    )
    const selected = key(current.provider, current.model)
    const variants = options.get(selected) || []
    const values = Array.from(new Set(["", ...variants, current.variant]))
    const away = !onLocalServer(ctx)
    const empty = loading ? "Loading models" : "Could not load the local server's models. Cancel and try again."
    return ui.col({ w: "full", h: "full", pad: 16, gap: 8 }, [
      ui.text(current.original ? "Edit alias" : "New model alias", { weight: "semibold", size: 16 }),
      ui.text("Name", { size: 13 }),
      ui.field({ key: "loom-alias-name", editor: name, placeholder: "Review, Coding…", w: "full", onSubmit: save }),
      ui.text("Model", { size: 13 }),
      ...(away
        ? [
            ui.text("New sessions open on your local server, so these are its models.", {
              size: 12,
              color: "text-muted",
              wrap: true,
              w: "full",
            }),
          ]
        : []),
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
        : ui.col({ w: "full", grow: 1, minH: 0 }, [
            away && !models.length
              ? statusLine(empty, { busy: loading, px: 0, slot: 10, gap: 8, h: 24 })
              : statusLine("No matching models", { busy: false, px: 0, slot: 10, gap: 8, h: 24 }),
          ]),
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.text(chosen?.name || "Choose a model", { size: 13, minW: 0, grow: 1, truncate: true }),
        ...(loading
          ? // An empty list says that it's loading.
            models.length
            ? [ui.loader({ size: 10 })]
            : []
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
