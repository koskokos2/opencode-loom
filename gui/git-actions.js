const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { installWatcher } = require("./git-watcher")
const { worktrees } = require("./worktrees")
const { installBackup } = require("./git-backup")
const { recovery } = require("./recovery")
const { installMaintenance } = require("./maintenance")
const { plainGitOutput } = require("./generated/git-recovery")
const { gitNotices } = require("./git-notice")
const { runReport } = require("./git-report")
const { actions, labels, busyInside, branchOptions, sameCheckout, needsConfirmation, canStash } = require("./git-model")

/** @typedef {import("./git-model").Plan} Plan */
/** @typedef {import("./git-model").GitAction} GitAction */
/** @typedef {{plan:Plan,runID:string,title:string,output:string,at:number,state:GitState,done?:RpcResults["gitPull"],recovery?:"push"|"changes",unconfirmed?:boolean,
 * notice?:ToastHandle,report?:import("../src/git-recovery").FailureReport,fixIn?:string}} Run `report` is what the Changes page knows about the failure; `fixIn` is where to fix it when the folder may be gone. */

/** @param {Rpc} rpc @param {Plan} plan @param {string} runID */
async function execute(rpc, plan, runID) {
  const { action, directory, target, stash = false, base, branch } = plan
  if (action === "pull") return rpc("gitPull", { directory, runID, stash })
  if (action === "push") return rpc("gitPush", { directory, runID })
  if (action === "discard") return rpc("gitDiscardAll", { directory })
  if (action === "switch" && target)
    return rpc("gitSwitch", { directory, runID, branch: target.name, remote: target.remote, stash })
  if ((action === "merge" || action === "rebase") && base && branch)
    return rpc("gitMergeBase", { directory, runID, branch, base, stash, rebase: action === "rebase" })
  throw new Error("Missing branch")
}
/** @param {Run} run @param {string} status */
function statusRow(run, status) {
  const { done } = run
  return ui.row({ w: "full", align: "center", gap: 6 }, [
    run.unconfirmed
      ? ui.icon("circle-exclamation", { size: 16, color: "status-warning" })
      : done
        ? ui.icon(done.ok ? "circle-check" : "circle-x", {
            size: 16,
            color: done.ok ? "status-success" : "status-danger",
          })
        : ui.loader({ size: 16 }),
    ui.text(`${run.title} · ${status}`, {
      key: "loom-git-status",
      size: 16,
      weight: "semibold",
      wrap: true,
      grow: 1,
      minW: 0,
    }),
  ])
}
/** @param {Plan} plan */
function actionTitle(plan) {
  const { action, base, target } = plan
  if (action === "discard") return "Discard changes"
  if (base) return `${labels[action]} ${action === "rebase" ? "onto " : ""}origin/${base}`
  return target ? `Switch to ${target.name}` : `${labels[action]} ${plan.branch}`
}
/** @param {WindowContext} ctx @param {TreeData} data */
function installGit(ctx, data) {
  const logView = scrollFades(ctx)
  const { Dialog, Server, System, Toast } = ctx.services
  const changed = ctx.CreateSignal()
  /** @type {Set<string>} */
  const preparing = new Set()
  const reports = recovery(ctx)
  const backups = installBackup(ctx, data, reports, busy, preparing)
  /** @type {Map<string,Run>} */
  const running = new Map()
  /** @type {Map<string,Run>} */
  const failures = new Map()
  const trees = worktrees(ctx, data, (directory) => preparing.has(directory), { failures, fix, show })
  const notices = gitNotices(Toast, {
    show,
    fix,
    backup,
    stash: ({ plan }) => void request(plan.action, plan.directory, plan),
  })
  /** @type {Run|undefined} */
  let current
  let disposed = false
  const isDisposed = () => disposed
  ctx.Disposing.Connect(() => {
    disposed = true
  })
  Server.OnEvent("rpc.opencode-worktree-sidebar.output", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const d = event.data
    if (!d || typeof d !== "object" || !("runID" in d) || !("text" in d) || typeof d.text !== "string") return
    for (const run of running.values()) {
      if (run.runID !== d.runID) continue
      run.output = (run.output + d.text).slice(-60000)
      if (current === run) changed.Fire()
    }
  })
  /** @param {Run} run */
  function show(run) {
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    else if (Dialog.AnyOpen() && !Dialog.IsOpen("git-output")) return
    current = run
    Dialog.Open("git-output")
    changed.Fire()
  }
  /** @param {Plan} plan @param {string} title @param {GitState} initial */
  async function start(plan, title, initial) {
    const { directory, action } = plan
    /** @type {Run} */
    const run = { plan, title, runID: System.RandomId(), output: "", state: initial, at: System.Now() }
    running.set(directory, run)
    data.invalidate()
    notices.progress(run)
    try {
      run.done = await execute(data.rpc, plan, run.runID)
    } catch {
      run.unconfirmed = true
      run.done = {
        ok: false,
        output: run.output + "\nLost contact with the Loom server. Check the checkout before retrying.",
      }
    }
    if (disposed) return
    notices.clear(directory)
    running.delete(directory)
    const key = JSON.stringify([directory, action])
    failures.delete(key)
    if (run.done.remaining?.length) {
      // With a stash, everything else was discarded and can be restored. Without one, nothing was.
      if (!run.done.stashBackup) run.done.ok = false
      run.done.output += "\nLeft in place: " + run.done.remaining.join(", ")
    }
    run.output = plainGitOutput(run.done.output).slice(-60000)
    run.done.output = run.output
    if (!run.done.ok) {
      failures.set(key, run)
      if (failures.size > 20) failures.delete(failures.keys().next().value || "")
    }
    if (current !== run || !Dialog.IsOpen("git-output")) notices.result(run)
    data.invalidate()
    changed.Fire()
    data.refreshFolder(directory, action === "pull" || action === "push")
  }
  /** @param {Run} run */
  function fix(run) {
    if (run.done) reports.fix(runReport(run), run.done, run.fixIn)
  }
  /** @param {Run} run */
  function backup({ plan, done }) {
    if (done?.stashBackup) backups.inspect(plan.directory, done.stashBackup)
  }
  /** @param {string} directory */
  function busy(directory) {
    data.groups()
    return busyInside(directory, data.projects(), data.index.list(), new Set(data.agents.running.keys()))
  }
  /** @param {string} directory */
  async function state(directory) {
    const result = await data.rpc("gitState", { directories: [directory], fresh: true, priorities: { [directory]: 3 } })
    const found = result.states.find((s) => s.directory === directory)
    if (!found) throw new Error("Could not read Git status for this folder.")
    return found
  }
  /** @param {GitState} git @param {GitAction} action @returns {Promise<Plan|undefined>} */
  async function prepare(git, action) {
    const { directory, branch, head, upstream, tracking } = git
    const plan = { directory, branch, head, upstream, tracking, action }
    const pr = data.prs.get(directory)
    const preferred = pr?.branch === branch && pr?.state !== "merged" ? pr?.base : undefined
    if (action === "switch") {
      const list = await data.rpc("gitBranches", { directory })
      if (disposed || Dialog.AnyOpen()) return
      const branches = branchOptions(list, preferred)
      if (!branches.length) throw new Error("There are no other branches to switch to.")
      const id = await Dialog.SelectAsync({
        title: "Switch branch",
        body: directory,
        placeholder: "Find a branch",
        options: branches.map((b, i) => ({
          value: String(i),
          label: b.name,
          group: b.remote ? "Remote branches" : "Local branches",
          ...(b.worktree ? { description: `Open in ${b.worktree}` } : {}),
        })),
      })
      if (!id) return
      const target = branches.at(Number(id))
      if (!target) return
      if (target.worktree) throw new Error(`Already checked out in ${target.worktree}`)
      return { ...plan, target }
    }
    if (action === "merge" || action === "rebase") {
      const list = await data.rpc("gitBranches", { directory })
      if (disposed || Dialog.AnyOpen()) return
      const base =
        preferred ||
        git.base ||
        list.defaultBranch ||
        ["main", "master"].find((n) => list.branches.some((b) => b.name === "origin/" + n))
      if (!base) throw new Error("No base branch found on origin.")
      return { ...plan, base, stash: git.changes > 0 }
    }
    return plan
  }
  /** @param {GitAction} action @param {string} directory @param {Plan|"push"} [retry] */
  async function request(action, directory, retry) {
    if (isDisposed()) return
    const run = running.get(directory)
    if (run) return show(run)
    if (preparing.has(directory) || trees.busy(directory)) return
    if (Dialog.IsOpen("switcher") || Dialog.IsOpen("git-output")) Dialog.Close()
    else if (Dialog.AnyOpen()) return
    preparing.add(directory)
    try {
      const shown = data.git.get(directory)
      const git = await state(directory)
      if (disposed || Dialog.AnyOpen()) return
      if (!actions(git).includes(action))
        throw new Error(action === "discard" ? "No changes to discard." : "This action requires a checked-out branch.")
      const plan = retry && retry !== "push" ? { ...retry, stash: true } : await prepare(git, action)
      if (!plan || isDisposed() || Dialog.AnyOpen()) return
      if (!sameCheckout(plan, git)) throw new Error("The checkout changed. Reopen the folder menu.")
      const title = actionTitle(plan)
      const agents = busy(directory)
      const confirmed =
        (retry !== "push" && !needsConfirmation(plan, shown, agents)) ||
        (await Dialog.ConfirmAsync({
          title: title + "?",
          body: [
            directory,
            `${plan.branch || "Detached HEAD"} · ${plan.head?.slice(0, 8) || "No commits"}`,
            plan.upstream && `Upstream: ${plan.upstream}`,
            action === "push" && "Git will push using the remote and refspec configured for this checkout.",
            action === "rebase" &&
              (plan.upstream !== `origin/${plan.base}` && (plan.upstream || plan.tracking)
                ? `Rebasing rewrites commits already pushed to ${plan.upstream || plan.tracking}. The next push may require a force push.`
                : "Rebasing rewrites local commits."),
            action === "discard" &&
              "Move staged, unstaged and untracked changes under this folder into a named stash. Ignored files and nested repositories stay in place.",
            plan.stash
              ? "Stash all changes including untracked files, reapply them afterward and keep the stash as a backup."
              : git.changes
                ? git.changes === 1
                  ? "1 file has local changes."
                  : `${git.changes} files have local changes.`
                : "",
            agents && "An agent is still active in this checkout. Its work may be affected.",
          ]
            .filter(Boolean)
            .join("\n"),
          confirmLabel: labels[action],
          destructive: action === "discard",
        }))
      if (!confirmed || isDisposed()) return
      const fresh = await state(directory)
      if (isDisposed()) return
      if (!sameCheckout(plan, fresh) || git.changes !== fresh.changes || (!agents && busy(directory)))
        throw new Error("The checkout or agent activity changed. Review the folder and try again.")
      await start(plan, title, fresh)
    } catch (error) {
      if (!disposed) Toast.Error(error instanceof Error ? error.message : "Could not start Git action.")
    } finally {
      preparing.delete(directory)
    }
  }
  function close() {
    current = undefined
    Dialog.Close()
  }
  function render() {
    changed.Version()
    const run = current
    if (!run) return ui.text("No Git action selected.", { pad: 12 })
    const { done, output, plan } = run
    const retry = done && !done.ok && !run.unconfirmed && canStash(plan, output)
    const status = run.unconfirmed ? "Result unknown" : done ? (done.ok ? "Completed" : "Failed") : "Running"
    return ui.col({ w: "full", h: "full", pad: 16, gap: 9 }, [
      statusRow(run, status),
      ui.text(plan.directory, { size: 12, color: "text-muted", truncate: true, help: plan.directory }),
      logView.frame({ key: "loom-git-output", w: "full", minH: 0, grow: 1, scrollY: true }, [
        ui.code({ key: "loom-git-log", content: output || status, w: "full", wrap: true }),
      ]),
      ...(done?.stashBackup
        ? [ui.text(`Stash backup · ${done.stashBackup}`, { size: 12, wrap: true, w: "full" })]
        : []),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.button({
          key: "loom-git-close",
          text: "Close",
          variant: "neutral",
          onPress: close,
        }),
        ...(done?.stashBackup
          ? [
              ui.button({
                key: "loom-git-backup",
                text: "View backup",
                size: "small",
                variant: "neutral",
                onPress: () => backup(run),
              }),
            ]
          : []),
        ...(run.unconfirmed
          ? [dismissNotice(run, failures, data, close)]
          : done && !done.ok
            ? [
                ui.button({
                  key: "loom-git-fix",
                  text: "Fix in new session",
                  size: "small",
                  variant: "ghost",
                  onPress: () => fix(run),
                }),
              ]
            : []),
        ...recoveryAction(run, close, data, retryPush),
        ...(retry
          ? [
              ui.button({
                key: "loom-git-stash",
                text: `Stash, ${plan.action} and reapply`,
                onPress: () => void request(plan.action, plan.directory, plan),
              }),
            ]
          : []),
        ...(output
          ? [
              ui.button({
                key: "loom-git-copy",
                text: "Copy output",
                variant: "ghost",
                onPress: () => System.CopyText(output),
              }),
            ]
          : []),
      ]),
    ])
  }
  ctx.AddDialog({
    id: "git-output",
    title: "Git output",
    size: "large",
    render,
    onDismiss: () => {
      current = undefined
    },
  })
  const retryPush = (/** @type {string} */ directory) => request("push", directory, "push")
  return {
    request,
    retryPush,
    busy,
    /** @param {string} directory */
    reserve(directory) {
      if (disposed || preparing.has(directory) || running.has(directory) || trees.busy(directory))
        throw new Error("Another Git action is running in this folder.")
      preparing.add(directory)
      let held = true
      return () => {
        if (held) preparing.delete(directory)
        held = false
      }
    },
    show,
    fix,
    failures,
    running,
    openIn: data.openIn,
    watcher: installWatcher(ctx, data),
    trees,
    backups,
    maintenance: installMaintenance(ctx, data, reports.maintain),
  }
}
/** @param {Run} run @param {Map<string,Run>} failures @param {TreeData} data @param {()=>void} close */
function dismissNotice(run, failures, data, close) {
  return ui.button({
    key: "loom-git-dismiss",
    text: "Dismiss notice",
    size: "small",
    onPress: () => {
      const key = JSON.stringify([run.plan.directory, run.plan.action])
      if (failures.get(key) === run) failures.delete(key)
      data.invalidate()
      close()
    },
  })
}
/** @param {Run} run @param {()=>void} close @param {TreeData} data @param {(directory:string)=>Promise<void>} retryPush */
function recoveryAction(run, close, data, retryPush) {
  if (!run.recovery) return []
  const directory = run.plan.directory
  const draft = run.plan.action === "draft" && !run.unconfirmed
  const push = run.recovery === "push" && !run.unconfirmed
  return [
    ui.button({
      key: "loom-recover-change",
      text: push ? "Retry push only" : draft ? "Retry drafting" : "Review changes",
      onPress: () => {
        close()
        task.defer(() => {
          if (push) void retryPush(directory)
          else void data.changes.working(directory, undefined, draft ? "draft" : undefined)
        })
      },
    }),
  ]
}
module.exports = { installGit }
