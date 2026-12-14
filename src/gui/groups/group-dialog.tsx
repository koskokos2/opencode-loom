import type { Ui } from "@opencode/plugin/gui"
import type { JSX } from "solid-js"
import { createMemo, createSignal, For, Show } from "solid-js"
import {
  addGroup,
  defaultGroupName,
  type FolderGroup,
  GROUP_COLORS,
  type GroupColor,
  nextGroupColor,
  updateGroup,
} from "../../folder-groups"
import { GROUP_ICON_CATEGORIES, searchGroupIcons } from "../../group-icons"
import { GROUP_ICONS } from "../../icons/group/catalog"
import { basename } from "../paths"
import type { GuiContext } from "../plugin-context"

export type GroupDialogDeps = {
  branch: (directory: string) => string | undefined
  ctx: GuiContext
  fadeEdges: (axis: "x" | "y") => (el: HTMLElement) => void
  folderGroups: () => readonly FolderGroup[]
  GroupIconSvg: (props: { name?: string; class?: string }) => JSX.Element
  setFolderGroups: (list: readonly FolderGroup[]) => void
  ui: Ui
}

export function createGroupDialog(deps: GroupDialogDeps) {
  const { branch, ctx, fadeEdges, folderGroups, GroupIconSvg, setFolderGroups, ui } = deps
  const openGroupDialog = (input: { directories?: readonly string[]; group?: FolderGroup }) => {
    const editing = input.group
    const directories = input.directories ?? []
    const [name, setName] = createSignal(
      editing?.name ??
        defaultGroupName(
          directories.map((directory) => branch(directory)),
          basename(directories[0] ?? ""),
        ),
    )
    const [color, setColor] = createSignal<GroupColor>(editing?.color ?? nextGroupColor(folderGroups()))
    // A new group starts with a random icon, which is quicker to keep or swap than picking from nothing.
    const [icon, setIcon] = createSignal<string | undefined>(
      editing ? editing.icon : GROUP_ICONS[Math.floor(Math.random() * GROUP_ICONS.length)]?.name,
    )
    const [showName, setShowName] = createSignal(editing ? !!editing.showName : true)
    const [iconQuery, setIconQuery] = createSignal("")
    const [category, setCategory] = createSignal<string>()
    ctx.dialogs.open((handle) => {
      const icons = createMemo(() => searchGroupIcons(iconQuery(), iconQuery().trim() ? undefined : category()))
      const save = () => {
        const title = name().trim()
        if (!title) return
        if (editing)
          setFolderGroups(
            updateGroup(folderGroups(), editing.id, {
              name: title,
              color: color(),
              icon: icon(),
              showName: showName(),
            }),
          )
        else
          setFolderGroups(
            addGroup(folderGroups(), {
              id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
              name: title,
              color: color(),
              icon: icon(),
              showName: showName(),
              members: directories,
              created: Date.now(),
            }),
          )
        handle.close()
      }
      return (
        <ui.Dialog
          title={ctx.t(editing ? "group.editTitle" : "group.createTitle")}
          description={editing ? undefined : directories.map(basename).join(", ")}
          size="normal"
          footer={
            <>
              <ui.Button variant="ghost" onClick={handle.close}>
                {ctx.t("group.cancel")}
              </ui.Button>
              <ui.Button variant="submit" disabled={!name().trim()} onClick={save}>
                {ctx.t(editing ? "group.save" : "group.create")}
              </ui.Button>
            </>
          }
        >
          <div class="wts-group-form" data-color={color()}>
            <div class="wts-group-top">
              <span class="wts-group-chip" aria-hidden="true">
                <Show when={icon()} fallback={<ui.Icon name="folder" size="small" />}>
                  {(iconName) => <GroupIconSvg name={iconName()} />}
                </Show>
              </span>
              <ui.TextInput
                label={ctx.t("group.name")}
                value={name()}
                onInput={setName}
                onSubmit={save}
                autofocus
                class="wts-group-name-input"
              />
              {/* Without an icon the name always shows, so the box reads checked and can't be cleared. */}
              <label class="wts-group-show-name" title={ctx.t("group.showNameHint")}>
                <input
                  type="checkbox"
                  checked={!icon() || showName()}
                  disabled={!icon()}
                  onChange={(event) => setShowName(event.currentTarget.checked)}
                />
                <span>{ctx.t("group.showName")}</span>
              </label>
            </div>
            <div class="wts-group-tools">
              <div class="wts-group-colours" role="radiogroup" aria-label={ctx.t("group.colour")}>
                <For each={GROUP_COLORS}>
                  {(choice) => (
                    <button
                      type="button"
                      role="radio"
                      class="wts-group-colour"
                      data-color={choice}
                      aria-checked={color() === choice}
                      aria-label={ctx.t(`group.colour.${choice}`)}
                      title={ctx.t(`group.colour.${choice}`)}
                      onClick={() => setColor(choice)}
                    />
                  )}
                </For>
              </div>
              <span class="wts-group-search" title={ctx.t("group.iconHint")}>
                <ui.TextInput
                  type="search"
                  label={ctx.t("group.searchIcons")}
                  placeholder={ctx.t("group.searchIcons")}
                  value={iconQuery()}
                  onInput={setIconQuery}
                />
              </span>
            </div>
            <Show when={!iconQuery().trim()}>
              <div
                class="wts-group-cats"
                ref={fadeEdges("x")}
                onWheel={(event) => {
                  // A mouse wheel only scrolls vertically; turn that into scrolling along the row.
                  if (event.deltaX || !event.deltaY) return
                  event.currentTarget.scrollLeft += event.deltaY
                  event.preventDefault()
                }}
              >
                <For each={[undefined, ...GROUP_ICON_CATEGORIES]}>
                  {(item) => (
                    <button
                      type="button"
                      class="wts-group-cat"
                      aria-pressed={category() === item}
                      onClick={() => setCategory(item)}
                    >
                      {item ?? ctx.t("group.allIcons")}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <div
              class="wts-group-grid"
              role="listbox"
              aria-label={ctx.t("group.icon")}
              ref={(el) => {
                fadeEdges("y")(el)
                requestAnimationFrame(() => {
                  const picked = el.querySelector<HTMLElement>('[aria-selected="true"]')
                  if (picked)
                    el.scrollTop = picked.offsetTop - el.offsetTop - (el.clientHeight - picked.offsetHeight) / 2
                })
              }}
            >
              <button
                type="button"
                role="option"
                class="wts-group-pick wts-group-pick-none"
                aria-selected={!icon()}
                aria-label={ctx.t("group.noIcon")}
                title={ctx.t("group.noIcon")}
                onClick={() => setIcon(undefined)}
              >
                <ui.Icon name="circle-ban-sign" size="small" />
              </button>
              <For each={icons()}>
                {(item) => (
                  <button
                    type="button"
                    role="option"
                    class="wts-group-pick"
                    aria-selected={icon() === item.name}
                    aria-label={item.name.replace(/-/g, " ")}
                    title={item.name.replace(/-/g, " ")}
                    onClick={() => setIcon(item.name)}
                  >
                    <GroupIconSvg name={item.name} />
                  </button>
                )}
              </For>
              <Show when={icons().length === 0}>
                <span class="wts-group-hint wts-group-empty">{ctx.t("group.noIcons")}</span>
              </Show>
            </div>
          </div>
        </ui.Dialog>
      )
    })
  }
  return openGroupDialog
}
