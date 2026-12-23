import { expect, test } from "bun:test"
import { host, loadGui } from "../support/native-host"

test("repository health covers every folder, however many there are", async () => {
  const { ctx } = host()
  const shown = []
  ctx.services.Toast.Show = (toast) => shown.push(toast.title)
  const folders = Array.from({ length: 150 }, (_, i) => `/work/${i}`)
  const batches = []
  const data = {
    git: new Map(folders.map((path) => [path, {}])),
    prefs: { options: () => ({ hidden: new Set() }) },
    rpc: async (_method, { directories }) => {
      batches.push(directories)
      const repo = directories.at(-1)
      return { repos: [{ repo, directory: repo, name: repo, issues: [{ kind: "stashes", count: 60 }], details: "" }] }
    },
  }
  const { installMaintenance } = loadGui("maintenance")
  await installMaintenance(ctx, data, () => {}).check()
  expect(batches.map((batch) => batch.length)).toEqual([100, 50])
  expect(batches.flat()).toEqual(folders)
  expect(shown).toEqual(["Git maintenance suggested for /work/99", "Git maintenance suggested for /work/149"])
})
