import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import type { Data } from "@opencode/client/solid"
import type { Context } from "@opencode/plugin/gui"

/** A named model choice for new sessions. An empty `variant` keeps the model's default reasoning. */
export type ModelAlias = { id: string; name: string; providerID: string; modelID: string; variant: string }

/** What the user picked in the alias step: an alias, the default model, or OpenCode's own picker. */
export type AliasChoice = { type: "alias"; alias: ModelAlias } | { type: "default" } | { type: "picker" }

type CatalogModel = {
  providerID: string
  providerName: string
  modelID: string
  name: string
  variants: string[]
}

export type AliasesDeps = {
  data: () => Data | undefined
  list: () => readonly ModelAlias[]
  set: (list: ModelAlias[]) => void
  recent: () => readonly { providerID: string; modelID: string }[]
}

const SET_MODEL_TIMEOUT_MS = 5_000
const SET_MODEL_INTERVAL_MS = 150
// How long a new session can stay off screen, still loading or left for another, and get its model once it shows.
const RETURN_TIMEOUT_MS = 60_000

// Variant ids are lowercase (`xhigh`, `max`); OpenCode's picker shows them capitalised.
export const variantLabel = (variant: string) => variant.charAt(0).toUpperCase() + variant.slice(1)

export function createAliases(ctx: Context, deps: AliasesDeps) {
  const ui = ctx.ui
  const synced = new Set<string>()

  // Models of connected, enabled providers, as the app's default location lists them. Undefined while loading.
  const catalog = createMemo<CatalogModel[] | undefined>(() => {
    const data = deps.data()
    if (!data) return undefined
    const ref = data.location.default()
    const models = data.location.model.list(ref)
    const providers = data.location.provider.list(ref)
    const integrations = data.location.integration.list(ref)
    if (!models || !providers) {
      if (!synced.has(ref.directory)) {
        synced.add(ref.directory)
        void Promise.all([
          data.location.model.sync(ref),
          data.location.provider.sync(ref),
          data.location.integration.sync(ref),
        ]).catch(() => synced.delete(ref.directory))
      }
      return undefined
    }
    const connected = (integrationID: string | undefined) =>
      !integrationID ||
      !integrations ||
      (integrations.find((item) => item.id === integrationID)?.connections.length ?? 0) > 0
    const usable = new Map(
      providers
        .filter((provider) => provider.activation !== "disabled" && connected(provider.integrationID))
        .map((provider) => [provider.id, provider.name]),
    )
    return models
      .filter((model) => model.enabled && model.status !== "deprecated" && (!model.type || model.type === "chat"))
      .flatMap((model) => {
        const providerName = usable.get(model.providerID)
        if (!providerName) return []
        return [
          {
            providerID: model.providerID,
            providerName,
            modelID: model.id,
            name: model.name.replace("(latest)", "").trim(),
            variants: model.variants.map((variant) => variant.id),
          },
        ]
      })
      .sort((a, b) => a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name))
  })

  const modelOf = (alias: Pick<ModelAlias, "providerID" | "modelID">) =>
    catalog()?.find((model) => model.providerID === alias.providerID && model.modelID === alias.modelID)

  // Unknown while the catalog loads, so nothing greys out before it has been checked.
  const available = (alias: ModelAlias) => {
    if (!catalog()) return true
    const model = modelOf(alias)
    return !!model && (!alias.variant || model.variants.includes(alias.variant))
  }

  // Model and reasoning lead, so a narrow row clips the provider rather than the reasoning level.
  const modelLine = (alias: ModelAlias) => {
    const name = modelOf(alias)?.name ?? alias.modelID
    return alias.variant ? `${name} · ${variantLabel(alias.variant)}` : name
  }
  const providerOf = (alias: ModelAlias) => modelOf(alias)?.providerName
  const describe = (alias: ModelAlias) => [modelLine(alias), providerOf(alias)].filter(Boolean).join(" · ")

  // A remembered choice is stored as "default", "picker" or "alias:<id>".
  const encode = (choice: AliasChoice) => (choice.type === "alias" ? `alias:${choice.alias.id}` : choice.type)
  // Undefined when nothing is remembered, or the remembered alias was deleted or can't be used now.
  const decode = (value: string): AliasChoice | undefined => {
    if (value === "default" || value === "picker") return { type: value }
    if (!value.startsWith("alias:")) return undefined
    const alias = deps.list().find((item) => item.id === value.slice("alias:".length))
    return alias && available(alias) ? { type: "alias", alias } : undefined
  }
  const choiceLabel = (choice: AliasChoice) =>
    choice.type === "alias"
      ? choice.alias.name
      : ctx.t(choice.type === "default" ? "aliases.defaultModel" : "aliases.otherModel")

  const applying = new Set<ReturnType<typeof setInterval>>()
  onCleanup(() => applying.forEach(clearInterval))
  // Sets the session's model while it is on screen, retrying while its composer and the model catalog load.
  const apply = (alias: ModelAlias, sessionID: string) => {
    const { name, providerID, modelID, variant } = alias
    const started = Date.now()
    let shown = 0
    const timer = setInterval(() => {
      const here = ctx.sessions.current()?.id === sessionID
      const model = { providerID, modelID, ...(variant ? { variant } : {}) }
      const done = here && ctx.screen.current()?.composer.setModel(model)
      if (here) shown += SET_MODEL_INTERVAL_MS
      const waiting = here ? shown < SET_MODEL_TIMEOUT_MS : Date.now() - started < RETURN_TIMEOUT_MS
      if (!done && waiting) return
      clearInterval(timer)
      applying.delete(timer)
      if (!done) ctx.toast.show({ variant: "error", title: ctx.t("aliases.failed", { name }) })
    }, SET_MODEL_INTERVAL_MS)
    applying.add(timer)
  }

  // Compared as text: the store can change a saved alias in place.
  const versionOf = (id: string) => {
    const alias = deps.list().find((item) => item.id === id)
    return alias && JSON.stringify([alias.name, alias.providerID, alias.modelID, alias.variant])
  }

  function Editor(props: { alias?: ModelAlias; onDone: () => void }) {
    const original = props.alias && { id: props.alias.id, version: versionOf(props.alias.id) }
    const [name, setName] = createSignal(props.alias?.name ?? "")
    const [picked, setPicked] = createSignal<{ providerID: string; modelID: string } | undefined>(
      props.alias ? { providerID: props.alias.providerID, modelID: props.alias.modelID } : undefined,
    )
    const [variant, setVariant] = createSignal(props.alias?.variant ?? "")
    const [search, setSearch] = createSignal("")
    const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set())
    const isPicked = (model: CatalogModel) =>
      picked()?.providerID === model.providerID && picked()?.modelID === model.modelID
    // Recently used models lead the list, then every provider; a recent model also stays listed in its provider.
    const recent = createMemo(() =>
      deps.recent().flatMap((item) => {
        const model = modelOf(item)
        return model ? [model] : []
      }),
    )
    const groups = createMemo(() => {
      const needle = search().trim().toLowerCase()
      const matches = (model: CatalogModel) =>
        !needle || `${model.name} ${model.providerName} ${model.modelID}`.toLowerCase().includes(needle)
      const byProvider = new Map<string, CatalogModel[]>()
      const recentMatches = recent().filter(matches)
      if (recentMatches.length > 0) byProvider.set(ctx.t("aliases.recent"), recentMatches)
      for (const model of catalog() ?? []) {
        if (!matches(model)) continue
        byProvider.set(model.providerName, [...(byProvider.get(model.providerName) ?? []), model])
      }
      return [...byProvider]
    })
    const pickedModel = () => {
      const value = picked()
      return value ? modelOf(value) : undefined
    }
    // Models don't name a default reasoning level, so a model with levels starts at Medium, else its first level.
    // A saved level stays until a model or level is picked, even while the model doesn't offer it.
    const [changed, setChanged] = createSignal(!props.alias)
    const effectiveVariant = () => {
      if (!changed()) return variant()
      const variants = pickedModel()?.variants ?? []
      if (variants.includes(variant())) return variant()
      return variants.includes("medium") ? "medium" : (variants[0] ?? "")
    }
    const levels = (model: CatalogModel) => {
      const current = effectiveVariant()
      return !current || model.variants.includes(current) ? model.variants : [...model.variants, current]
    }
    const save = () => {
      const model = picked()
      if (!model || !name().trim()) return
      if (original && versionOf(original.id) !== original.version)
        return ctx.toast.show({ variant: "error", title: ctx.t("aliases.changed") })
      const next: ModelAlias = {
        id: original?.id ?? crypto.randomUUID(),
        name: name().trim(),
        providerID: model.providerID,
        modelID: model.modelID,
        variant: effectiveVariant(),
      }
      const list = [...deps.list()]
      const index = list.findIndex((item) => item.id === next.id)
      if (index === -1) list.push(next)
      else list[index] = next
      deps.set(list)
      props.onDone()
    }
    return (
      <ui.Dialog
        title={ctx.t(props.alias ? "aliases.edit" : "aliases.new")}
        size="large"
        footer={
          <>
            <ui.Button variant="ghost" onClick={props.onDone}>
              {ctx.t("aliases.cancel")}
            </ui.Button>
            <ui.Button variant="submit" disabled={!name().trim() || !picked()} onClick={save}>
              {ctx.t("aliases.save")}
            </ui.Button>
          </>
        }
      >
        <div class="wla-editor">
          <label class="wla-field">
            <span class="wla-label">{ctx.t("aliases.name")}</span>
            <ui.TextInput
              label={ctx.t("aliases.name")}
              placeholder={ctx.t("aliases.namePlaceholder")}
              value={name()}
              onInput={setName}
              autofocus
            />
          </label>
          <div class="wla-field wla-grow">
            <span class="wla-label">{ctx.t("aliases.model")}</span>
            <div class="wla-picker">
              <div class="wla-picker-search">
                <ui.TextInput
                  type="search"
                  label={ctx.t("aliases.searchModels")}
                  placeholder={ctx.t("aliases.searchModels")}
                  value={search()}
                  onInput={setSearch}
                />
              </div>
              <div class="wla-models">
                <Show
                  when={catalog()}
                  fallback={
                    <div class="wla-note">
                      <span class="wts-spinner" aria-hidden="true" /> {ctx.t("aliases.loading")}
                    </div>
                  }
                >
                  <For each={groups()} fallback={<div class="wla-note">{ctx.t("aliases.noModels")}</div>}>
                    {([provider, models]) => {
                      const isRecent = provider === ctx.t("aliases.recent")
                      const open = () => !!search().trim() || !collapsed().has(provider)
                      const toggle = () => {
                        const next = new Set(collapsed())
                        if (next.has(provider)) next.delete(provider)
                        else next.add(provider)
                        setCollapsed(next)
                      }
                      return (
                        <>
                          <button type="button" class="wla-group" aria-expanded={open()} onClick={toggle}>
                            <ui.Icon name={open() ? "chevron-down" : "chevron-right"} size="small" />
                            <span>{provider}</span>
                            <span class="wla-group-count">{models.length}</span>
                          </button>
                          <Show when={open()}>
                            <For each={models}>
                              {(model) => {
                                const selected = () => isPicked(model)
                                return (
                                  // The picked row carries its reasoning level, so it is a row holding a button and
                                  // a select rather than one button.
                                  <div class="wla-model" aria-selected={selected()}>
                                    <button
                                      type="button"
                                      class="wla-model-pick"
                                      onClick={() => {
                                        setPicked({ providerID: model.providerID, modelID: model.modelID })
                                        setChanged(true)
                                      }}
                                    >
                                      <Show when={selected()}>
                                        <ui.Icon name="check" size="small" class="wla-check" />
                                      </Show>
                                      <span class="wla-model-name">{model.name}</span>
                                      <Show when={isRecent}>
                                        <span class="wla-model-provider">{model.providerName}</span>
                                      </Show>
                                    </button>
                                    <Show when={selected() && model.variants.length > 0}>
                                      <div class="wla-model-reasoning">
                                        <ui.Select
                                          label={ctx.t("aliases.reasoning")}
                                          options={levels(model).map((value) => ({
                                            value,
                                            label: variantLabel(value),
                                          }))}
                                          value={effectiveVariant() || undefined}
                                          onChange={(value) => {
                                            setVariant(value)
                                            setChanged(true)
                                          }}
                                        />
                                      </div>
                                    </Show>
                                  </div>
                                )
                              }}
                            </For>
                          </Show>
                        </>
                      )
                    }}
                  </For>
                </Show>
              </div>
            </div>
          </div>
        </div>
      </ui.Dialog>
    )
  }

  const openEditor = (alias?: ModelAlias) =>
    ctx.dialogs.open((handle) => <Editor alias={alias} onDone={handle.close} />)

  const move = (index: number, step: number) => {
    const list = [...deps.list()]
    const target = index + step
    if (target < 0 || target >= list.length) return
    ;[list[index], list[target]] = [list[target], list[index]]
    deps.set(list)
  }

  const remove = async (alias: ModelAlias) => {
    const ok = await ctx.dialogs.confirm({
      title: ctx.t("aliases.deleteTitle", { name: alias.name }),
      confirm: ctx.t("aliases.delete"),
      danger: true,
    })
    if (ok) deps.set(deps.list().filter((item) => item.id !== alias.id))
  }

  function SettingsSection(): JSX.Element {
    return (
      <ui.SettingsSection
        title={ctx.t("aliases.title")}
        footer={
          <div class="wla-footer">
            <ui.Button size="small" variant="neutral" icon="plus" onClick={() => openEditor()}>
              {ctx.t("aliases.add")}
            </ui.Button>
          </div>
        }
      >
        <Show
          when={deps.list().length > 0}
          fallback={
            <ui.SettingsRow
              id="model-aliases"
              title={ctx.t("aliases.empty")}
              description={ctx.t("aliases.description")}
            />
          }
        >
          <For each={deps.list()}>
            {(alias, index) => (
              <ui.SettingsRow
                id={index() === 0 ? "model-aliases" : undefined}
                title={<span classList={{ "wla-missing": !available(alias) }}>{alias.name}</span>}
                description={
                  <span classList={{ "wla-missing": !available(alias) }}>
                    {available(alias) ? describe(alias) : ctx.t("aliases.unavailable", { model: describe(alias) })}
                  </span>
                }
              >
                <div class="wla-actions">
                  <ui.IconButton
                    icon="arrow-up"
                    size="small"
                    variant="ghost-muted"
                    label={ctx.t("aliases.moveUp")}
                    disabled={index() === 0}
                    onClick={() => move(index(), -1)}
                  />
                  <ui.IconButton
                    icon="arrow-up"
                    class="wla-down"
                    size="small"
                    variant="ghost-muted"
                    label={ctx.t("aliases.moveDown")}
                    disabled={index() === deps.list().length - 1}
                    onClick={() => move(index(), 1)}
                  />
                  <ui.IconButton
                    icon="pencil-line"
                    size="small"
                    variant="ghost-muted"
                    label={ctx.t("aliases.edit")}
                    onClick={() => openEditor(alias)}
                  />
                  <ui.IconButton
                    icon="trash"
                    size="small"
                    variant="ghost-muted"
                    label={ctx.t("aliases.delete")}
                    onClick={() => void remove(alias)}
                  />
                </div>
              </ui.SettingsRow>
            )}
          </For>
        </Show>
      </ui.SettingsSection>
    )
  }

  /** The pop-up's step between picking a folder and creating its session. */
  function Step(props: {
    folder: string
    onBack: () => void
    /** `remember` is set when the user ticked the step's "don't ask again" box. */
    onPick: (choice: AliasChoice, remember: boolean) => void
    /** Starts the "don't ask again" box ticked, for a step asked for over a remembered choice. */
    remembered?: boolean
    /** Tooltip of the "don't ask again" box, naming where the step was opened from. */
    rememberHint: string
    /** Shown at the end of the step's header, such as a shortcuts button. */
    end?: JSX.Element
  }): JSX.Element {
    const [search, setSearch] = createSignal("")
    const [remember, setRemember] = createSignal(!!props.remembered)
    const pick = (choice: AliasChoice) => props.onPick(choice, remember())
    const matches = (text: string) => !search().trim() || text.toLowerCase().includes(search().trim().toLowerCase())
    const aliases = () => deps.list().filter((alias) => matches(`${alias.name} ${describe(alias)}`))
    // The step replaces the focused folder row, and the dialog then moves focus to its first button (Back), so the
    // search box takes focus once that has settled.
    let root: HTMLDivElement | undefined
    onMount(() => requestAnimationFrame(() => root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()))
    return (
      <div class="wts" ref={root}>
        <div class="wla-step-head">
          <ui.IconButton
            icon="chevron-left"
            size="small"
            variant="ghost-muted"
            label={ctx.t("aliases.back")}
            onClick={props.onBack}
          />
          <span class="wla-step-title">{ctx.t("aliases.stepTitle", { folder: props.folder })}</span>
          <span class="wts-tabs-end">{props.end}</span>
        </div>
        <div class="wts-search">
          <ui.TextInput
            type="search"
            label={ctx.t("aliases.searchAliases")}
            placeholder={ctx.t("aliases.searchAliases")}
            value={search()}
            onInput={setSearch}
            autofocus
          />
        </div>
        <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("aliases.searchAliases")}>
          <For each={aliases()}>
            {(alias) => (
              <button
                type="button"
                role="option"
                class="wts-row wla-choice"
                data-wts-key={alias.id}
                disabled={!available(alias)}
                title={available(alias) ? undefined : ctx.t("aliases.unavailable", { model: describe(alias) })}
                onClick={() => pick({ type: "alias", alias })}
              >
                <span class="wts-label">{alias.name}</span>
                <span class="wla-choice-model">
                  <span class="wla-choice-line">{modelLine(alias)}</span>
                  <Show when={providerOf(alias)}>
                    {(provider) => <span class="wla-choice-line">{provider()}</span>}
                  </Show>
                </span>
              </button>
            )}
          </For>
          <Show when={matches(ctx.t("aliases.defaultModel"))}>
            <button
              type="button"
              role="option"
              class="wts-row wla-choice"
              data-wts-key="default"
              onClick={() => pick({ type: "default" })}
            >
              <span class="wts-label">{ctx.t("aliases.defaultModel")}</span>
            </button>
          </Show>
          <Show when={matches(ctx.t("aliases.otherModel"))}>
            <button
              type="button"
              role="option"
              class="wts-row wla-choice"
              data-wts-key="picker"
              onClick={() => pick({ type: "picker" })}
            >
              <span class="wts-label">{ctx.t("aliases.otherModel")}</span>
            </button>
          </Show>
          <Show
            when={
              aliases().length === 0 && !matches(ctx.t("aliases.defaultModel")) && !matches(ctx.t("aliases.otherModel"))
            }
          >
            <div class="wts-status wts-empty" role="status">
              <span class="wts-empty-message">{ctx.t("aliases.noModels")}</span>
              <span class="wts-empty-actions">
                <ui.Button size="small" variant="ghost" onClick={() => setSearch("")}>
                  {ctx.t("dialog.clearSearch")}
                </ui.Button>
              </span>
            </div>
          </Show>
        </div>
        <label class="wla-remember" title={props.rememberHint}>
          <input type="checkbox" checked={remember()} onChange={(event) => setRemember(event.currentTarget.checked)} />
          <span>{ctx.t("aliases.remember")}</span>
        </label>
      </div>
    )
  }

  return { SettingsSection, Step, apply, available, encode, decode, choiceLabel }
}
