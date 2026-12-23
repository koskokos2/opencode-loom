import type { Context } from "@opencode/plugin/gui"

/** Names for the controls that act on every file. Past the server's listing limit they only reach the listed ones. */
export const listedLabels = (ctx: Pick<Context, "t">, unlisted: () => number) => {
  const pick = (all: string, listed: string) => ctx.t(unlisted() > 0 ? listed : all)
  return {
    stageAll: () => pick("changes.stageAll", "changes.stageListed"),
    revertAll: () => pick("changes.revertAll", "changes.revertListed"),
    revertFolder: () => pick("changes.revertFolder", "changes.revertFolderListed"),
  }
}
