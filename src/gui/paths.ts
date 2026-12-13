// Folder paths come from the OS, so Windows paths use backslashes.
export const basename = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path

export const isInside = (root: string, path: string) => {
  const trim = (value: string) => value.replace(/[\\/]+$/, "")
  const base = trim(root)
  const inner = trim(path)
  return inner === base || inner.startsWith(`${base}/`) || inner.startsWith(`${base}\\`)
}
