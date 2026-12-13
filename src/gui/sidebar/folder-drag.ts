import { createSignal } from "solid-js"
import { addToGroup, type FolderGroup, withoutMembers } from "../../folder-groups"
import { GROUP_KEY_PREFIX } from "../paths"

export type FolderDragDeps = {
  folderGroups: () => readonly FolderGroup[]
  groupFor: (directory: string) => FolderGroup | undefined
  openGroupDialog: (input: { directories?: readonly string[]; group?: FolderGroup }) => void
  setFolderGroups: (list: readonly FolderGroup[]) => void
}

export function createFolderDrag(deps: FolderDragDeps) {
  const { folderGroups, groupFor, openGroupDialog, setFolderGroups } = deps

  // Dragging one folder onto another groups them; onto a grouped folder adds it to that group. Dropping a grouped
  // folder anywhere else in the list takes it out of its group.
  const [draggedFolder, setDraggedFolder] = createSignal<string>()
  const [dropFolder, setDropFolder] = createSignal<string>()
  const canDropOn = (target: string) => {
    const dragged = draggedFolder()
    if (!dragged || dragged === target) return false
    const group = groupFor(target)
    return !group || group !== groupFor(dragged)
  }
  const dropOnFolder = (target: string) => {
    const dragged = draggedFolder()
    endFolderDrag()
    if (!dragged || dragged === target) return
    const group = groupFor(target)
    if (group) setFolderGroups(addToGroup(folderGroups(), group.id, [dragged]))
    else openGroupDialog({ directories: [target, dragged] })
  }
  const endFolderDrag = () => {
    setDraggedFolder(undefined)
    setDropFolder(undefined)
  }
  const folderDragHandlers = (directory: () => string) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      if (!event.dataTransfer) return
      event.dataTransfer.effectAllowed = "move"
      event.dataTransfer.setData("text/plain", directory())
      setDraggedFolder(directory())
    },
    onDragEnd: endFolderDrag,
    onDragOver: (event: DragEvent) => {
      if (!canDropOn(directory())) return
      event.preventDefault()
      event.stopPropagation()
      setDropFolder(directory())
    },
    onDragLeave: (event: DragEvent) => {
      const next = event.relatedTarget
      if (next instanceof Node && event.currentTarget instanceof Node && event.currentTarget.contains(next)) return
      if (dropFolder() === directory()) setDropFolder(undefined)
    },
    onDrop: (event: DragEvent) => {
      if (!canDropOn(directory())) return
      event.preventDefault()
      event.stopPropagation()
      dropOnFolder(directory())
    },
  })
  // A collapsed group's row takes any folder not already in it.
  const groupDragHandlers = (id: string) => {
    const key = GROUP_KEY_PREFIX + id
    const accepts = () => {
      const dragged = draggedFolder()
      return !!dragged && groupFor(dragged)?.id !== id
    }
    return {
      onDragOver: (event: DragEvent) => {
        if (!accepts()) return
        event.preventDefault()
        event.stopPropagation()
        setDropFolder(key)
      },
      onDragLeave: (event: DragEvent) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget instanceof Node && event.currentTarget.contains(next)) return
        if (dropFolder() === key) setDropFolder(undefined)
      },
      onDrop: (event: DragEvent) => {
        if (!accepts()) return
        event.preventDefault()
        event.stopPropagation()
        const dragged = draggedFolder()
        endFolderDrag()
        if (dragged) setFolderGroups(addToGroup(folderGroups(), id, [dragged]))
      },
    }
  }
  // The list takes a grouped folder dropped outside its own group: onto another group's tag or rail it moves there,
  // anywhere else it leaves its group.
  const listDragHandlers = {
    onDragOver: (event: DragEvent) => {
      const dragged = draggedFolder()
      if (!dragged || !groupFor(dragged)) return
      event.preventDefault()
      setDropFolder(undefined)
    },
    onDrop: (event: DragEvent) => {
      const dragged = draggedFolder()
      endFolderDrag()
      const group = dragged ? groupFor(dragged) : undefined
      if (!dragged || !group) return
      event.preventDefault()
      const inside = event.target instanceof Element && event.target.closest<HTMLElement>(".wts-group")
      const target = inside ? inside.dataset.group : undefined
      if (target === group.id) return
      setFolderGroups(
        target ? addToGroup(folderGroups(), target, [dragged]) : withoutMembers(folderGroups(), [dragged]),
      )
    },
  }
  return { dropFolder, folderDragHandlers, groupDragHandlers, listDragHandlers }
}
