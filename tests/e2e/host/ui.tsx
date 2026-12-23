// The app's component kit (`ctx.ui`) as plain, accessible HTML: buttons are buttons with their labels, menus use menu
// roles, dialogs the dialog role. Tests find what the plugin renders through these roles and names, as a person would.
import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import type {
  UiButtonProps,
  UiCodeProps,
  UiDialogProps,
  UiIconButtonProps,
  UiIconProps,
  UiKeybindProps,
  UiLoaderProps,
  UiMarkdownProps,
  UiMenuEntry,
  UiMenuGroupProps,
  UiMenuItem,
  UiMenuProps,
  UiMenuSubProps,
  UiSelectProps,
  UiSettingsLayoutProps,
  UiSettingsRowProps,
  UiSettingsSectionProps,
  UiSwitchProps,
  UiTextInputProps,
  UiTooltipProps,
} from "@opencode/plugin/gui"

const Icon = (props: UiIconProps) => {
  const size = () => (props.size === "large" ? 20 : props.size === "small" ? 14 : 16)
  return (
    <svg
      class={`host-icon ${props.class ?? ""}`}
      data-icon={props.name}
      width={size()}
      height={size()}
      aria-hidden="true"
    />
  )
}

const Button = (props: UiButtonProps) => (
  <button
    type={props.type ?? "button"}
    class={`host-button ${props.class ?? ""}`}
    data-variant={props.variant}
    disabled={props.disabled}
    aria-busy={props.busy ? "true" : undefined}
    autofocus={props.autofocus}
    onClick={(event) => props.onClick?.(event)}
  >
    <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
    {props.children}
  </button>
)

const IconButton = (props: UiIconButtonProps) => (
  <button
    type="button"
    class={`host-icon-button ${props.class ?? ""}`}
    aria-label={props.label}
    title={props.label}
    aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
    aria-busy={props.busy ? "true" : undefined}
    disabled={props.disabled}
    onClick={(event) => props.onClick?.(event)}
  >
    <Icon name={props.icon} />
  </button>
)

const Tooltip = (props: UiTooltipProps) => <span class="host-tooltip">{props.children}</span>

/** Closes the open menu when an item is chosen; set by the menu that renders the items. */
let closeOpenMenu: (() => void) | undefined

const MenuItem = (props: UiMenuItem) => (
  <button
    type="button"
    role="menuitem"
    class="host-menu-item"
    disabled={props.disabled}
    onClick={() => {
      const close = closeOpenMenu
      props.onSelect()
      close?.()
    }}
  >
    <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
    {props.label}
  </button>
)
const MenuSeparator = () => <hr role="separator" class="host-menu-separator" />
const MenuGroup = (props: UiMenuGroupProps) => (
  <div role="group" aria-label={props.label} class="host-menu-group">
    <div class="host-menu-group-label">{props.label}</div>
    {props.children}
  </div>
)
const MenuSub = (props: UiMenuSubProps) => {
  const [open, setOpen] = createSignal(false)
  const toggle = () => {
    setOpen(!open())
    props.onOpenChange?.(open())
  }
  return (
    <div class="host-menu-sub">
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open()}
        disabled={props.disabled}
        onClick={toggle}
      >
        {props.label}
      </button>
      <Show when={open()}>
        <div role="menu" aria-label={props.label} class="host-menu">
          {props.children}
        </div>
      </Show>
    </div>
  )
}
const menuEntry = (entry: UiMenuEntry): JSX.Element => {
  if (entry.type === "separator") return <MenuSeparator />
  if (entry.type === "group")
    return (
      <MenuGroup label={entry.label}>
        <For each={entry.items}>{(item) => <MenuItem {...item} />}</For>
      </MenuGroup>
    )
  return <MenuItem {...entry} />
}

const Menu = (props: UiMenuProps) => {
  const [open, setOpen] = createSignal(false)
  let root: HTMLDivElement | undefined
  const close = () => setOpen(false)
  const outside = (event: PointerEvent) => {
    if (root && !root.contains(event.target as Node)) close()
  }
  document.addEventListener("pointerdown", outside, true)
  onCleanup(() => document.removeEventListener("pointerdown", outside, true))
  return (
    <div class="host-menu-root" ref={root}>
      <button
        type="button"
        class="host-menu-trigger"
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open()}
        disabled={props.disabled}
        onClick={() => {
          setOpen(!open())
          closeOpenMenu = open() ? close : undefined
        }}
      >
        <Show when={props.trigger !== "button"} fallback={props.label}>
          <Icon name={props.icon ?? "dot-grid"} />
        </Show>
      </button>
      <Show when={open()}>
        <div role="menu" aria-label={props.label} class="host-menu">
          <For each={props.items}>{menuEntry}</For>
        </div>
      </Show>
    </div>
  )
}

const Loader = (props: UiLoaderProps) => <span class={`host-loader ${props.class ?? ""}`} aria-hidden="true" />

const Dialog = (props: UiDialogProps) => (
  <div role="dialog" aria-modal="true" aria-label={props.title} class="host-dialog" data-size={props.size ?? "normal"}>
    <h2 class="host-dialog-title">{props.title}</h2>
    <Show when={props.description}>
      <p class="host-dialog-description">{props.description}</p>
    </Show>
    <div class="host-dialog-body">{props.children}</div>
    <Show when={props.footer}>
      <footer class="host-dialog-footer">{props.footer}</footer>
    </Show>
  </div>
)

const Switch = (props: UiSwitchProps) => (
  <label class="host-switch">
    <input
      type="checkbox"
      role="switch"
      checked={props.checked}
      disabled={props.disabled}
      aria-label={props.hideLabel ? props.label : undefined}
      onChange={(event) => props.onChange(event.currentTarget.checked)}
    />
    <Show when={!props.hideLabel}>
      <span>{props.label}</span>
    </Show>
  </label>
)

const TextInput = (props: UiTextInputProps) => {
  let input: HTMLInputElement | undefined
  onMount(() => {
    if (props.autofocus) input?.focus()
  })
  return (
    <input
      ref={input}
      type={props.type ?? "text"}
      class={`host-input ${props.class ?? ""}`}
      aria-label={props.label}
      aria-invalid={props.invalid ? "true" : undefined}
      placeholder={props.placeholder}
      value={props.value}
      disabled={props.disabled}
      onInput={(event) => props.onInput(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.isComposing) props.onSubmit?.(event.currentTarget.value)
      }}
    />
  )
}

function Select<T extends string>(props: UiSelectProps<T>) {
  return (
    <select
      class={`host-select ${props.class ?? ""}`}
      aria-label={props.label}
      disabled={props.disabled}
      value={props.value ?? ""}
      onChange={(event) => props.onChange(event.currentTarget.value as T)}
    >
      <Show when={props.value === undefined}>
        <option value="" disabled>
          {props.placeholder ?? props.label}
        </option>
      </Show>
      <For each={props.options}>{(option) => <option value={option.value}>{option.label}</option>}</For>
    </select>
  )
}

const Keybind = (props: UiKeybindProps) => <kbd class={`host-kbd ${props.class ?? ""}`}>{props.keys.join("")}</kbd>
const Markdown = (props: UiMarkdownProps) => <div class={`host-markdown ${props.class ?? ""}`}>{props.text}</div>
const Code = (props: UiCodeProps) => (
  <pre class={`host-code ${props.class ?? ""}`}>
    <code>{props.content}</code>
  </pre>
)
const SettingsLayout = (props: UiSettingsLayoutProps) => (
  <section class="host-settings" aria-label={props.title}>
    <h2>{props.title}</h2>
    <Show when={props.description}>
      <p>{props.description}</p>
    </Show>
    {props.actions}
    {props.children}
  </section>
)
const SettingsSection = (props: UiSettingsSectionProps) => (
  <section class="host-settings-section">
    <Show when={props.title}>
      <h3>{props.title}</h3>
    </Show>
    {props.children}
    {props.footer}
  </section>
)
const SettingsRow = (props: UiSettingsRowProps) => (
  <div class="host-settings-row" id={props.id}>
    <div>
      <div>{props.title}</div>
      <Show when={props.description}>
        <div class="host-settings-description">{props.description}</div>
      </Show>
    </div>
    {props.children}
  </div>
)

export const ui = {
  Icon,
  Button,
  IconButton,
  Tooltip,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuGroup,
  MenuSub,
  Loader,
  Dialog,
  Switch,
  TextInput,
  Select,
  Keybind,
  Markdown,
  Code,
  SettingsLayout,
  SettingsSection,
  SettingsRow,
}
