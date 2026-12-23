// @ts-expect-error The Desktop plugin is plain JavaScript, checked by its own project.
import { groupSessions, visibleRows } from "../../gui/model"

type Row = { item?: { id: string } }

const sessions = Array.from({ length: 5000 }, (_, index) => ({
  id: `s${index}`,
  title: `${index % 10 ? "Review" : "Investigate"} change ${index}`,
  serverId: "local",
  directory: `/project-${index % 20}/folder-${index % 100}`,
  updated: index,
}))
const options = { limit: 5, limits: new Map(), groups: [], hidden: new Set(), unread: new Set() }
const samples = Array.from({ length: 55 }, () => {
  const start = performance.now()
  const model = groupSessions(sessions, [], [], { local: [], global: [] })
  const { rows } = visibleRows(model, new Map(), new Set(), "investigate", options) as { rows: Row[] }
  if (rows.filter((row) => row.item).length !== 500) throw new Error("Expected 500 matching sessions")
  return performance.now() - start
})
  .slice(5)
  .sort((a, b) => a - b)
const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
console.log(`Search 5,000 sessions across 100 folders: p95 ${p95.toFixed(2)} ms (budget 30 ms)`)
if (p95 >= 30) process.exitCode = 1
