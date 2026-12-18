const ui = require("@opencode/ui")

// Desktop 2.6.0 denies built-in commands to packages. This dialog uses
// the same catalog as the composer and only changes the originating draft.
/** @param {WindowContext} ctx */
function installModelPicker(ctx) {
  const { Dialog, Models, Composer, Toast } = ctx.services
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  let cursor = 0
  let count = 0
  /** @type {(()=>boolean)|undefined} */
  let current
  /** @type {TaskHandle|undefined} */
  let focus
  function close() {
    current = undefined
    focus?.cancel()
  }
  ctx.Disposing.Connect(close)
  editor.Changed.Connect(() => {
    cursor = 0
  })
  editor.KeyPressed.Connect((key) => {
    if (key === "Escape") return editor.SetText("")
    if (count) cursor = (cursor + (key === "ArrowUp" ? -1 : 1) + count) % count
    changed.Fire()
  })
  /** @param {ModelEntry} model */
  function select(model) {
    const active = current?.()
    Dialog.Close()
    if (!active) return Toast.Error("The draft is no longer active.")
    if (!Models.List().some((m) => m.modelId === model.modelId && m.providerId === model.providerId))
      return Toast.Error("That model is no longer available.")
    Composer.SetModel(model.providerId, model.modelId)
    Composer.Focus()
  }
  ctx.AddDialog({
    id: "draft-model",
    title: "Choose a model",
    size: "large",
    onDismiss: close,
    render: () => {
      changed.Version()
      const query = editor.Text().toLowerCase().trim()
      const models = Models.List().filter(
        (m) => !query || [m.name, m.modelId, m.providerName, m.providerId].join(" ").toLowerCase().includes(query),
      )
      count = models.length
      if (cursor >= count) cursor = 0
      const selected = cursor
      return ui.col({ w: "full", h: "full", gap: 8, pad: 12 }, [
        ui.field({
          key: "loom-model-search",
          editor,
          w: "full",
          placeholder: "Search models and providers",
          clearable: !!query,
          keys: ["ArrowUp", "ArrowDown", ...(query ? ["Escape"] : [])],
          onSubmit: () => {
            if (models.length) select(models[selected])
          },
        }),
        models.length
          ? ui.virtualList({
              key: "loom-model-list",
              grow: 1,
              w: "full",
              minH: 0,
              count,
              estimatedRowHeight: 36,
              scrollToIndex: selected,
              version: JSON.stringify([query, selected, models.map((m) => [m.providerId, m.modelId, m.name])]),
              rowKey: (i) => "loom-model-row-" + JSON.stringify([models[i].providerId, models[i].modelId]),
              renderRow: (i) => {
                const model = models[i]
                return ui.frame(
                  {
                    direction: "row",
                    role: "button",
                    key: "loom-model-" + i,
                    focusable: true,
                    label: model.name,
                    help: model.providerId + "/" + model.modelId,
                    selected: i === selected,
                    hover: "surface-hover",
                    w: "full",
                    h: 36,
                    px: 8,
                    gap: 8,
                    align: "center",
                    radius: 6,
                    onPress: () => select(model),
                  },
                  [
                    ui.text(model.name, { grow: 1, minW: 0, truncate: true, size: 14 }),
                    ui.text(model.providerName || model.providerId, {
                      maxW: 150,
                      truncate: true,
                      size: 12,
                      color: "text-muted",
                    }),
                  ],
                )
              },
            })
          : ui.text(query ? "No matching models" : "No models available. Connect a provider in Desktop.", {
              color: "text-muted",
              size: 13,
            }),
      ])
    },
  })
  /** @param {()=>boolean} active */
  return (active) => {
    if (Dialog.AnyOpen()) return Toast.Error("Choose a model in the composer.")
    current = active
    cursor = 0
    editor.SetText("")
    Dialog.Open("draft-model")
    focus = task.delay(0.05, () => {
      if (Dialog.IsOpen("draft-model")) editor.Focus()
    })
  }
}
module.exports = { installModelPicker }
