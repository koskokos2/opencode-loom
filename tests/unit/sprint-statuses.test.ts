import { expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { createPrLoads } from "../../src/gui/prs/pr-loads"
import { createSprintPolling, type SprintPollingDeps } from "../../src/gui/prs/sprint-polling"
import type { SprintPullRequests } from "../../src/rpc/linear-types"

test("every PR of a large sprint gets its review decision and checks, even when one request fails", async () => {
  const prs = Array.from({ length: 230 }, (_, i) => ({ id: `PR_${i}`, repo: "a/b", number: i, review: "", checks: "" }))
  const [sprint, setSprint] = createSignal<SprintPullRequests>()
  const asked: number[] = []
  const rpc = {
    linearSprintPrs: async () => ({ status: "ok", cycles: [], folders: {}, tickets: [{ id: "T", prs }] }),
    githubPullRequestStatuses: async ({ ids }: { ids: string[] }) => {
      asked.push(ids.length)
      if (asked.length === 2) throw new Error("Connection closed")
      // The server answers for the first 100 only.
      return {
        status: "ok",
        statuses: Object.fromEntries(ids.slice(0, 100).map((id) => [id, { review: "APPROVED", checks: "SUCCESS" }])),
      }
    },
  }
  const nothing = () => undefined
  const { loadSprint } = createSprintPolling(
    () =>
      ({
        gitDirectories: () => [],
        gitRpc: () => rpc,
        hiddenTeamsKey: () => "",
        loads: createPrLoads(),
        prs: nothing,
        requests: { wrap: (target: unknown) => target },
        setLinearReady: nothing,
        setSprint,
        setSprintLoadedAt: nothing,
        setSprintRefreshError: nothing,
        setSprintTriedAt: nothing,
        sprint,
        stores: { sprintTeams: { value: { hidden: [] } } },
      }) as unknown as SprintPollingDeps,
  )
  await loadSprint()
  expect(asked).toEqual([100, 100, 30])
  const blank = sprint()?.tickets[0].prs.flatMap((pr) => (pr.review ? [] : [pr.number]))
  expect(blank).toEqual(Array.from({ length: 100 }, (_, i) => i + 100))
})
