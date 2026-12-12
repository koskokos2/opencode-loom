import { GROUP_ICONS, type GroupIcon } from "./icons/group/catalog"
import { wordsMatch } from "./folder-groups"

const files = import.meta.glob<string>("./icons/group/*.svg", { query: "?raw", import: "default", eager: true })

// Tabler's files carry its own `icon` classes, which could pick up the app's icon styles.
const SVGS = new Map(
  Object.entries(files).map(([path, svg]) => [
    path.slice(path.lastIndexOf("/") + 1, -".svg".length),
    svg.replace(/\sclass="[^"]*"/, ""),
  ]),
)

export const groupIconSvg = (name: string | undefined) => (name ? SVGS.get(name) : undefined)

export const GROUP_ICON_CATEGORIES = [...new Set(GROUP_ICONS.map((icon) => icon.category))]

/** Icons whose name or tags match every word of the query; name matches first, in catalog order. */
export const searchGroupIcons = (query: string, category?: string): readonly GroupIcon[] => {
  const needle = query.trim()
  const pool = category ? GROUP_ICONS.filter((icon) => icon.category === category) : GROUP_ICONS
  if (!needle) return pool
  const byName = pool.filter((icon) => wordsMatch(icon.name, needle))
  const named = new Set(byName)
  return [
    ...byName,
    ...pool.filter((icon) => !named.has(icon) && wordsMatch(`${icon.category} ${icon.tags.join(" ")}`, needle)),
  ]
}
