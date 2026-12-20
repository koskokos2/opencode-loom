const TEST_COLOR = "#e37933"
type FileBadge = { label: string; color: `#${string}` }
const EXTENSION_BADGES: Record<string, FileBadge> = {
  ts: { label: "TS", color: "#519aba" },
  mts: { label: "TS", color: "#519aba" },
  cts: { label: "TS", color: "#519aba" },
  tsx: { label: "TS", color: "#519aba" },
  js: { label: "JS", color: "#cbcb41" },
  mjs: { label: "JS", color: "#cbcb41" },
  cjs: { label: "JS", color: "#cbcb41" },
  jsx: { label: "JS", color: "#519aba" },
  json: { label: "{}", color: "#cbcb41" },
  jsonc: { label: "{}", color: "#cbcb41" },
  md: { label: "M↓", color: "#519aba" },
  mdx: { label: "M↓", color: "#519aba" },
  html: { label: "<>", color: "#e37933" },
  css: { label: "#", color: "#519aba" },
  scss: { label: "#", color: "#f55385" },
  svg: { label: "SV", color: "#a074c4" },
  yml: { label: "Y", color: "#a074c4" },
  yaml: { label: "Y", color: "#a074c4" },
  toml: { label: "CF", color: "#6d8086" },
  sh: { label: "$", color: "#8dc149" },
  bash: { label: "$", color: "#8dc149" },
  sql: { label: "Q", color: "#f55385" },
  prisma: { label: "PR", color: "#519aba" },
  graphql: { label: "GQ", color: "#f55385" },
  py: { label: "PY", color: "#519aba" },
  go: { label: "GO", color: "#519aba" },
  rs: { label: "RS", color: "#e37933" },
  rb: { label: "RB", color: "#cc3e44" },
  java: { label: "JV", color: "#cc3e44" },
  kt: { label: "KT", color: "#e37933" },
  swift: { label: "SW", color: "#e37933" },
  php: { label: "PH", color: "#a074c4" },
  c: { label: "C", color: "#519aba" },
  h: { label: "H", color: "#a074c4" },
  cpp: { label: "C+", color: "#519aba" },
  cs: { label: "C#", color: "#8dc149" },
  vue: { label: "VU", color: "#8dc149" },
  svelte: { label: "SV", color: "#cc3e44" },
  tf: { label: "TF", color: "#a074c4" },
  proto: { label: "PB", color: "#519aba" },
  dockerfile: { label: "DK", color: "#519aba" },
  lock: { label: "LK", color: "#6d8086" },
}

const isTestPath = (path: string) => {
  const lower = path.toLowerCase()
  const name = lower.split("/").pop() ?? lower
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) ||
    /_test\.(go|py|rs)$/.test(name) ||
    /^test_.*\.py$/.test(name) ||
    name.endsWith("_spec.rb") ||
    /(?:test|spec)\.(java|kt|swift)$/.test(name) ||
    /(^|\/)__tests__\//.test(lower)
  )
}

export const badgeOf = (path: string): FileBadge => {
  const name = (path.split("/").pop() ?? path).toLowerCase()
  const test = isTestPath(path)
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return EXTENSION_BADGES.dockerfile
  if (name === "makefile") return { label: "MK", color: "#e37933" }
  if (name.startsWith(".env")) return { label: "EN", color: "#cbcb41" }
  const ext = name.includes(".") ? (name.split(".").pop() ?? "") : ""
  const base = EXTENSION_BADGES[ext] ?? { label: ext.slice(0, 2).toUpperCase() || "·", color: "#8b949e" }
  return test ? { label: base.label, color: TEST_COLOR } : base
}

export const splitPath = (path: string) => {
  const index = path.lastIndexOf("/")
  return index === -1 ? { dir: "", name: path } : { dir: path.slice(0, index + 1), name: path.slice(index + 1) }
}
