type FileBadge = { label: string; color: string }

const TEST_COLOR = "#e37933"

// Follows VS Code / Cursor's Seti palette, with orange for test files and dedicated colors for common configs/languages.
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
  json5: { label: "{}", color: "#cbcb41" },
  md: { label: "M↓", color: "#519aba" },
  mdx: { label: "M↓", color: "#519aba" },
  html: { label: "<>", color: "#e37933" },
  htm: { label: "<>", color: "#e37933" },
  xml: { label: "<>", color: "#e37933" },
  css: { label: "#", color: "#519aba" },
  scss: { label: "#", color: "#f55385" },
  sass: { label: "#", color: "#f55385" },
  less: { label: "#", color: "#519aba" },
  svg: { label: "SV", color: "#a074c4" },
  png: { label: "IM", color: "#a074c4" },
  jpg: { label: "IM", color: "#a074c4" },
  jpeg: { label: "IM", color: "#a074c4" },
  gif: { label: "IM", color: "#a074c4" },
  webp: { label: "IM", color: "#a074c4" },
  ico: { label: "IM", color: "#a074c4" },
  yml: { label: "Y", color: "#a074c4" },
  yaml: { label: "Y", color: "#a074c4" },
  toml: { label: "CF", color: "#6d8086" },
  ini: { label: "CF", color: "#6d8086" },
  env: { label: "EN", color: "#cbcb41" },
  sh: { label: "$", color: "#8dc149" },
  bash: { label: "$", color: "#8dc149" },
  zsh: { label: "$", color: "#8dc149" },
  fish: { label: "$", color: "#8dc149" },
  sql: { label: "Q", color: "#f55385" },
  prisma: { label: "PR", color: "#519aba" },
  graphql: { label: "GQ", color: "#f55385" },
  gql: { label: "GQ", color: "#f55385" },
  tsp: { label: "TP", color: "#519aba" },
  py: { label: "PY", color: "#519aba" },
  go: { label: "GO", color: "#519aba" },
  rs: { label: "RS", color: "#e37933" },
  rb: { label: "RB", color: "#cc3e44" },
  java: { label: "JV", color: "#cc3e44" },
  kt: { label: "KT", color: "#e37933" },
  kts: { label: "KT", color: "#e37933" },
  swift: { label: "SW", color: "#e37933" },
  php: { label: "PH", color: "#a074c4" },
  c: { label: "C", color: "#519aba" },
  h: { label: "H", color: "#a074c4" },
  cpp: { label: "C+", color: "#519aba" },
  cc: { label: "C+", color: "#519aba" },
  cxx: { label: "C+", color: "#519aba" },
  hpp: { label: "H+", color: "#a074c4" },
  cs: { label: "C#", color: "#8dc149" },
  vue: { label: "VU", color: "#8dc149" },
  svelte: { label: "SV", color: "#cc3e44" },
  tf: { label: "TF", color: "#a074c4" },
  tfvars: { label: "TF", color: "#a074c4" },
  proto: { label: "PB", color: "#519aba" },
  dockerfile: { label: "DK", color: "#519aba" },
  lock: { label: "LK", color: "#6d8086" },
  lockb: { label: "LK", color: "#6d8086" },
}

const isTestFile = (name: string) =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) ||
  /_test\.(go|py|rs)$/.test(name) ||
  /^test_.*\.py$/.test(name) ||
  name.endsWith("_spec.rb") ||
  /(?:test|spec)\.(java|kt|swift)$/.test(name)

// Path checks run for every listed file on each refresh and filter change, so results are kept per path.
const PATH_CHECK_CACHE_MAX = 60_000
const cachedCheck = (check: (path: string) => boolean) => {
  const cache = new Map<string, boolean>()
  return (path: string) => {
    let result = cache.get(path)
    if (result === undefined) {
      if (cache.size >= PATH_CHECK_CACHE_MAX) cache.clear()
      result = check(path)
      cache.set(path, result)
    }
    return result
  }
}

export const isTestPath = cachedCheck((path) => {
  const lower = path.toLowerCase()
  const name = lower.split("/").pop() ?? lower
  return isTestFile(name) || /(^|\/)__tests__\//.test(lower)
})

export const LOCKFILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "composer.lock",
  "pipfile.lock",
  "flake.lock",
  "go.sum",
])

export const isGeneratedPath = cachedCheck((path) => {
  const lower = path.toLowerCase()
  const name = lower.split("/").pop() ?? lower
  return (
    LOCKFILES.has(name) ||
    /\.(generated|gen)\.[^/]+$/.test(name) ||
    name.endsWith(".g.dart") ||
    /\.pb\.[^/]+$/.test(name) ||
    name.endsWith(".snap") ||
    /\.min\.(js|css)$/.test(name) ||
    name.endsWith(".map") ||
    /(^|\/)(dist|generated|__generated__)\//.test(lower)
  )
})

export const badgeOf = (path: string): FileBadge => {
  const name = (path.split("/").pop() ?? path).toLowerCase()
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return { label: "DK", color: "#519aba" }
  if (name === "makefile" || name === "gnumakefile") return { label: "MK", color: "#e37933" }
  if (name === "package.json") return { label: "{}", color: "#8dc149" }
  if (name === "package-lock.json" || name === "pnpm-lock.yaml" || name === "yarn.lock")
    return { label: "LK", color: "#6d8086" }
  if (name === "tsconfig.json" || (name.startsWith("tsconfig.") && name.endsWith(".json")))
    return { label: "{}", color: "#519aba" }
  if (name === ".gitignore" || name === ".gitattributes" || name === ".gitmodules")
    return { label: "G", color: "#6d8086" }
  if (name === ".env" || name.startsWith(".env.")) return { label: "EN", color: "#cbcb41" }
  if (name === "license" || name.startsWith("license.") || name === "copying") return { label: "LC", color: "#cbcb41" }

  const ext = name.includes(".") ? (name.split(".").pop() ?? "") : ""
  const base = EXTENSION_BADGES[ext] ?? { label: "·", color: "currentColor" }
  if (isTestFile(name)) return { label: base.label, color: TEST_COLOR }
  if (/\.stories\.[cm]?[jt]sx?$/.test(name)) return { label: base.label, color: "#f55385" }
  return base
}
