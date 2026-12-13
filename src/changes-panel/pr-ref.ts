export type PrRef = { repo: string; number: number }
export const prRefKey = (pr: PrRef) => `${pr.repo}#${pr.number}`
/** The side tab showing a PR's changes; the repo keeps its case, as PR tabs do. */
export const prChangesTabId = (pr: PrRef) => `changes/${pr.repo}/${pr.number}`
const PR_CHANGES_TAB = /^changes\/([\w.-]+)\/([\w.-]+)\/(\d+)$/
export const prOfChangesTab = (id: string): PrRef | undefined => {
  const match = PR_CHANGES_TAB.exec(id)
  return match ? { repo: `${match[1]}/${match[2]}`, number: Number(match[3]) } : undefined
}
