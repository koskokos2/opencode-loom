const FORBIDDEN = new Set("~^:?*[\\\u007f")

/** Whether Git accepts `name` as a branch, by the rules of `git check-ref-format --branch`. */
export const isBranchName = (name: string) =>
  !name.startsWith("-") &&
  !name.endsWith(".") &&
  !name.includes("..") &&
  !name.includes("@{") &&
  Array.from(name).every((char) => char > " " && !FORBIDDEN.has(char)) &&
  name.split("/").every((part) => !!part && !part.startsWith(".") && !part.endsWith(".lock"))

/** A branch name or file path as part of a REST URL: `#`, `?` or `%` in it must not end or change the path. */
export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/")
