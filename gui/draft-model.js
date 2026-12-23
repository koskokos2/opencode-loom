/** @param {ModelAlias} alias @param {Pick<ModelEntry,"providerId"|"modelId">[]} models */
function available(alias, models) {
  return models.some((model) => model.providerId === alias.providerID && model.modelId === alias.modelID)
}

/** @param {string} value @param {ModelAlias[]} list @param {Pick<ModelEntry,"providerId"|"modelId">[]} models */
function decode(value, list, models) {
  if (value === "picker" || value === "default") return value
  return list.find((alias) => "alias:" + alias.id === value && available(alias, models))
}

/** How long after opening a draft you can come back to it and still get its alias. */
const RETURN_MS = 60_000

// Tabs.Open returns the ID before Desktop switches to that tab. Never apply
// a selection to the old composer, or to another draft in the same folder.
/** @param {WindowContext} ctx */
function createDraftOpener(ctx) {
  const { Tabs, Composer, Commands, Models, System, Toast } = ctx.services
  /** The drafts still waiting for their model. @type {Map<string,TaskHandle>} */
  const timers = new Map()
  ctx.Disposing.Connect(() => timers.forEach((timer) => timer.cancel()))
  /** @param {string} directory @param {ModelAlias|"default"|"picker"} choice */
  function open(directory, choice) {
    const id = Tabs.Open({ directory, server: "local" })
    if (!id) {
      Toast.Error("Could not open the draft")
      return
    }
    timers.get(id)?.cancel()
    if (choice === "default") return
    const started = System.Now()
    let attempts = 0
    let applied = false
    function current() {
      const tab = Tabs.List().find((entry) => entry.active)
      return tab?.id === id && tab.kind === "draft" && tab.server === "local" && tab.directory === directory
    }
    /** @param {number} seconds */
    const again = (seconds) => void timers.set(id, task.delay(seconds, follow))
    function follow() {
      if (!current()) {
        if (applied || typeof choice === "string") return
        if (System.Now() - started < RETURN_MS) return again(0.1)
        return Toast.Error(`Couldn't set the model for “${choice.name}” because you left the draft.`)
      }
      if (Composer.Active() && Composer.Directory() === directory) {
        if (choice === "picker") {
          if (!Commands.Run("model")) Toast.Error("The model picker is unavailable.")
          return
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
      if (++attempts < 30) again(0.1)
      else Toast.Error("Check the model in the composer. The selected model or variant was unavailable.")
    }
    again(0.05)
  }
  return open
}

module.exports = { available, decode, createDraftOpener }
