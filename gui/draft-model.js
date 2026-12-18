/** @param {ModelAlias} alias @param {ModelEntry[]} models */
function available(alias, models) {
  return models.some((model) => model.providerId === alias.providerID && model.modelId === alias.modelID)
}

/** @param {string} value @param {ModelAlias[]} list @param {ModelEntry[]} models */
function decode(value, list, models) {
  if (value === "picker" || value === "default") return value
  return list.find((alias) => "alias:" + alias.id === value && available(alias, models))
}

// Tabs.Open returns the ID before Desktop switches to that tab. Never apply
// a selection to the old composer, or to another draft in the same folder.
/** @param {WindowContext} ctx @param {(current:()=>boolean)=>void} pick */
function createDraftOpener(ctx, pick) {
  const { Tabs, Composer, Commands, Models, Toast } = ctx.services
  /** @type {TaskHandle|undefined} */
  let timer
  ctx.Disposing.Connect(() => timer?.cancel())
  /** @param {string} directory @param {ModelAlias|"default"|"picker"} choice */
  function open(directory, choice) {
    timer?.cancel()
    const id = Tabs.Open({ directory, server: "local" })
    if (!id) {
      Toast.Error("Could not open the draft")
      return
    }
    if (choice === "default") return
    let attempts = 0
    let applied = false
    function current() {
      const tab = Tabs.List().find((entry) => entry.active)
      return tab?.id === id && tab.kind === "draft" && tab.server === "local" && tab.directory === directory
    }
    function follow() {
      if (!current()) return
      if (Composer.Active() && Composer.Directory() === directory) {
        if (choice === "picker") {
          try {
            if (Commands.Run("model")) return
          } catch {
            // Some hosts restrict commands to the calling plugin.
          }
          return pick(() => current() && Composer.Active() && Composer.Directory() === directory)
        } else if (choice !== "default") {
          if (applied) {
            const model = Composer.Model()
            if (
              model?.providerId === choice.providerID &&
              model.modelId === choice.modelID &&
              (!choice.variant || model.variant === choice.variant)
            )
              return
          } else if (available(choice, Models.List())) {
            Composer.SetModel(choice.providerID, choice.modelID, choice.variant || undefined)
            applied = true
          }
        }
      }
      if (++attempts < 30) timer = task.delay(0.1, follow)
      else Toast.Error("Check the model in the composer. The selected model or variant was unavailable.")
    }
    timer = task.delay(0.05, follow)
  }
  return open
}

module.exports = { available, decode, createDraftOpener }
