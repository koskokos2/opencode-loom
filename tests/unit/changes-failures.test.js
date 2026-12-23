import { expect, mock, test } from "bun:test"
import { workingWrites } from "../../gui/changes-write"
import { pageFailures } from "../../gui/changes-failures"
import { runReport } from "../../gui/git-report"

// Desktop provides this module at runtime.
mock.module("@opencode/ui", () => ({}))

const directory = "/repo"
const binding = { directory, sessionId: "current", tab: "changes" }
const file = { path: "a.ts", staged: "M" }
const state = { directory, branch: "main", head: "1" }

/** A commit that fails with `reply`, as the host reports it before the page adds what it knows. */
async function failedCommit(reply) {
  const toasts = []
  const time = { now: 1000 }
  const ctx = {
    services: {
      Sessions: { Routed: () => ({ id: "current", directory, serverId: "local" }) },
      Layout: { PanelState: () => "visible" },
      Dialog: {},
      Toast: {
        Error() {},
        Show(spec) {
          const toast = { ...spec, open: true }
          toasts.push(toast)
          return { Dismiss: () => (toast.open = false) }
        },
      },
      System: { Now: () => time.now, RandomId: () => "run" },
    },
  }
  const data = {
    agents: { conflicts: () => [] },
    invalidate() {},
    refreshFolder() {},
    rpc: async (method) => {
      if (method === "gitState") return { states: [state] }
      if (method === "gitChanges") return { unchanged: true }
      if (!reply) throw new Error("offline")
      return { ok: false, committed: false, pushed: false, ...reply }
    },
  }
  const fixed = []
  const shown = []
  const git = {
    reserve: () => () => {},
    busy: () => false,
    failures: new Map(),
    fix: (run) => fixed.push(runReport(run)),
    show: (run) => shown.push(run),
  }
  const page = pageFailures(ctx, git, { fix: (report) => fixed.push(report) })
  const write = workingWrites(ctx, data, git, binding, () => {}, undefined, page.settle)
  await write("gitCommit", { directory, message: "Change" }, new Map([[file.path, file]]), "v1", () => true)
  return { page, toasts, fixed, shown, time, open: () => toasts.filter((toast) => toast.open) }
}
const labels = (toast) => toast.actions.map((action) => action.label)

test("Start again replaces the rocket's plain failure notice", async () => {
  const { page, open, shown } = await failedCommit({ changed: true, output: "Changes detected while drafting." })
  expect(open().map(labels)).toEqual([["Show output"]])
  const runs = []
  page.show(directory, {
    title: "Changes detected while drafting",
    actions: ["Review changes", "Start again"].map((label) => ({ label, run: () => runs.push(label) })),
  })
  expect(open().map((toast) => toast.title)).toEqual(["Changes detected while drafting"])
  expect(labels(open()[0])).toEqual(["Review changes", "Start again", "Show output"])
  open()[0].actions[1].run()
  open()[0].actions[2].run()
  expect(runs).toEqual(["Start again"])
  expect(shown).toHaveLength(1)
})

test("Fix in new session gets the commit message, files and hook diagnosis the page sent", async () => {
  const { page, open, fixed, shown } = await failedCommit({ output: "pre-commit hook failed" })
  const details = [
    { label: "Diagnosis", text: "a Git hook rejected the commit" },
    { label: "Commit message", text: "Change" },
  ]
  const report = {
    action: "commit the 1 staged files",
    source: "Loom's Git changes panel: Commit",
    directory,
    at: 1,
    command: "git commit -m <the message below>",
    details,
    output: "pre-commit hook failed",
  }
  page.show(directory, { title: "Commit failed", description: "A Git hook rejected the commit" }, report)
  expect(open().map(labels)).toEqual([["Fix in new session", "Show output"]])
  open()[0].actions[0].run()
  expect(fixed).toEqual([{ ...report, at: 1000, state }])
  open()[0].actions[1].run()
  // Git output offers the same fix.
  expect(runReport(shown[0])).toMatchObject({ details, command: report.command, state })
})

test("one notice stays when the page adds nothing or the result is unknown", async () => {
  const plain = await failedCommit({ output: "nothing to commit" })
  plain.page.show(directory, { title: "Couldn't draft commit message" })
  expect(plain.toasts).toHaveLength(1)
  expect(plain.open()).toHaveLength(1)
  const unknown = await failedCommit()
  unknown.page.show(directory, { title: "Commit failed" }, { action: "commit", directory, output: "" })
  expect(unknown.toasts.map((toast) => toast.title)).toEqual(["Commit · Result unknown"])
})

test("an earlier failure or one in another folder doesn't hide the page's own error", async () => {
  const { page, open, time } = await failedCommit({ output: "nothing to commit" })
  page.show("/other", { title: "Other folder" })
  time.now += 6000
  page.show(directory, { title: "Later" })
  expect(open().map((toast) => toast.title)).toEqual(["Commit failed", "Other folder", "Later"])
})
