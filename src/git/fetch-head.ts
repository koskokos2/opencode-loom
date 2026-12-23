import { capture } from "./run"

let option: Promise<string[]> | undefined

/**
 * The option that keeps a `git fetch` in `directory` from replacing FETCH_HEAD, which a pull running there, or in a
 * terminal, reads. Empty before Git 2.29, which would refuse the option.
 */
export const keepFetchHead = (directory: string) =>
  (option ??= capture(directory, ["version"]).then((text) => {
    const [, major, minor] = /(\d+)\.(\d+)/.exec(text ?? "") ?? []
    // Asked again when git didn't answer.
    if (!major) option = undefined
    return Number(major) > 2 || (major === "2" && Number(minor) >= 29) ? ["--no-write-fetch-head"] : []
  }))
