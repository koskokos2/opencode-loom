import { createGrouping, type GroupingDeps } from "../support/seams"

const rows = Array.from({ length: 5000 }, (_, index) => ({
  id: `s${index}`,
  title: `${index % 10 ? "Review" : "Investigate"} change ${index}`,
  projectID: `p${index % 20}`,
  directory: `project-${index % 20}/folder-${index % 100}`,
  updated: index,
  idle: undefined,
  viewed: undefined,
  busy: undefined,
  empty: false,
  model: undefined,
}))
const { groupsFor } = createGrouping({
  projects: () => [],
  sessions: () => rows,
  branch: () => "main",
  branchPr: () => undefined,
  heldRank: () => undefined,
  stripKindOf: () => undefined,
  stores: {
    folders: { value: { hidden: [] } },
    folderGroups: { value: { list: [] } },
    branchLine: { value: { shown: true } },
    sessionOrder: { value: { by: "recent" } },
  } as unknown as GroupingDeps["stores"],
})
const samples = Array.from({ length: 55 }, () => {
  const start = performance.now()
  const matches = groupsFor("investigate")?.flatMap((p) => p.worktrees.flatMap((w) => w.sessions))
  if (matches?.length !== 500) throw new Error("Expected 500 matching sessions")
  return performance.now() - start
})
  .slice(5)
  .sort((a, b) => a - b)
const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
console.log(`Search 5,000 sessions across 100 folders: p95 ${p95.toFixed(2)} ms (budget 30 ms)`)
if (p95 >= 30) process.exitCode = 1
