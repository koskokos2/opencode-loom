const { busyButtons } = require("./busy-buttons")
const { prKey } = require("./generated/pr-queue")
const { savedValue } = require("./stores")
const { rerunJobs } = require("./generated/rerun-requests")
const { mergeLabel } = require("./pr-merges")
const { pendingRuns, retryable } = require("./pr-checks")
const { plural, t, withCode } = require("./pr-parts")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {import("./pr-write").Intent} Intent */
/** @typedef {ReturnType<typeof import("./pr-merges").mergeTracker>} Tracker */
/** @typedef {"merge"|"squash"|"rebase"} Method */
/** @param {Detail} pr */
function canReview(pr) {
  return pr.state === "OPEN" && !pr.draft && !pr.viewerIsAuthor && pr.author !== pr.viewer && !!pr.headSha
}
/** @param {Detail} pr */
function canDelete(pr) {
  return !pr.fork && !pr.merge?.deleteBranch && !!pr.branch && pr.branch !== pr.base
}
/** @param {Rpc} rpc @param {Detail} pr @param {boolean} request @returns {Intent} */
function decision(rpc, pr, request) {
  const action = request ? "Request changes" : "Approve"
  const target = { repo: pr.repo, number: pr.number, sha: pr.headSha }
  const vars = { number: pr.number, sha: pr.headSha.slice(0, 7) }
  return {
    title: request ? t("pr.requestChangesTitle", vars) : t("pr.approveTitle", vars),
    action,
    note: request ? t("pr.requestChangesDescription", vars) : t("pr.approveDescription", vars),
    placeholder: request ? t("pr.requestChangesPlaceholder") : undefined,
    success: request ? t("pr.requestedChangesToast", vars) : t("pr.approvedToast", vars),
    context: `${pr.title}\nAny pending review comments on this revision will be submitted.`,
    draft: request ? { key: "request", initial: "" } : undefined,
    write(body, next) {
      if (!canReview(next) || next.viewerReview !== pr.viewerReview || (!request && next.viewerReview === "APPROVED"))
        throw new Error("Review status changed. Refresh the pull request.")
      return request ? rpc("githubRequestChanges", { ...target, body }) : rpc("githubApprovePullRequest", target)
    },
  }
}
/** Merges the commit on screen; GitHub refuses if it isn't the head any more or can't merge. Returns nothing when the answer
 * was lost, which leaves the merge unconfirmed.
 * @param {Rpc} rpc @param {Detail} pr @param {Tracker} tracker @param {Method} method @param {boolean} remove @param {string} title */
async function merge(rpc, pr, tracker, method, remove, title) {
  try {
    const result = await rpc("githubMergePullRequest", {
      repo: pr.repo,
      number: pr.number,
      sha: pr.headSha,
      method,
      ...(title.trim() && method !== "rebase" ? { title } : {}),
      ...(remove && canDelete(pr) ? { branch: pr.branch, deleteBranch: true } : {}),
    })
    tracker.record(pr, result.ok ? result.pending || "merged" : "failed")
    return result
  } catch {
    tracker.record(pr, "pending")
  }
}
/** @param {Detail} pr @param {boolean} failed */
function runs(pr, failed) {
  const pending = pendingRuns(pr)
  return Array.from(
    new Set(
      pr.checkItems.flatMap((c) =>
        c.runId && !pending.has(c.runId) && (!failed || c.status === "fail" || c.status === "cancelled")
          ? [c.runId]
          : [],
      ),
    ),
  ).sort((a, b) => a - b)
}
/** @param {Rpc} rpc @param {Detail} pr @param {boolean} failed @param {number} [job]
 * @param {(pr:Detail,jobs:import("./generated/rerun-requests").RerunRequest["jobs"])=>void} [started] @returns {Intent} */
function rerun(rpc, pr, failed, job, started) {
  const ids = runs(pr, failed)
  const action = job ? "Re-run job" : failed ? "Re-run failed" : "Re-run all"
  return {
    direct: failed || !!job,
    target: `rerun:${job ?? (failed ? "failed" : "all")}`,
    action,
    title: job || failed ? action : t("pr.rerunAllTitle"),
    note: job || failed ? undefined : plural("pr.rerunAllDescription", ids.length),
    success: t("pr.rerunStarted"),
    context: job
      ? `Restart ${pr.checkItems.find((c) => c.jobId === job)?.name}.`
      : `Restart ${failed ? "unsuccessful" : "all"} jobs in ${ids.length} workflow runs.`,
    async write(_, latest) {
      const pending = pendingRuns(latest)
      if (
        latest.state !== "OPEN" ||
        !latest.merge?.canMerge ||
        (job
          ? !latest.checkItems.some((c) => c.jobId === job && retryable(c, pending))
          : !ids.length || !ids.every((id) => runs(latest, failed).includes(id)))
      )
        throw new Error("The checks changed. Refresh and try again.")
      const result = await rpc("githubRerunChecks", job ? { repo: pr.repo, job } : { repo: pr.repo, runs: ids, failed })
      const check = pr.checkItems.find((c) => c.jobId === job)
      const what = job && check ? check : failed ? "failed" : "all"
      const refused = result.refused ?? []
      const restarted = ids.filter((id) => !refused.includes(id))
      if (result.ok) started?.(pr, rerunJobs(pr.checkItems, what, restarted))
      return result
    },
  }
}
/** @param {Method} m */
const methodLabel = (m) => t(m === "squash" ? "pr.squashMerge" : m === "rebase" ? "pr.rebaseMerge" : "pr.mergeCommit")
/** @param {Method} m */
const methodHint = (m) =>
  t(m === "squash" ? "pr.squashMergeHint" : m === "rebase" ? "pr.rebaseMergeHint" : "pr.mergeCommitHint")
// Undefined hides Merge (draft, closed, no permission). A reason shows it
// disabled with that reason as its tooltip.
/** @param {Detail} pr @param {Tracker} tracker @returns {{reason?:string}|undefined} */
function mergeState(pr, tracker) {
  const settings = pr.merge
  if (!settings?.canMerge || !settings.methods.length || pr.draft || pr.state !== "OPEN") return
  const tracked = tracker.find(pr)
  // An unconfirmed or failed merge can be tried again, and one of an older commit says nothing about this one.
  if (tracked?.pr.headSha === pr.headSha && tracked.state !== "failed" && tracked.state !== "pending")
    return { reason: mergeLabel(tracked.state, pr.number) }
  if (settings.queue) return { reason: t("pr.mergeQueue") }
  if (pr.mergeable === "CONFLICTING" || pr.mergeState === "DIRTY") return { reason: t("pr.mergeConflicts") }
  if (pr.mergeState === "BEHIND") return { reason: t("pr.mergeBehind") }
  if (pr.mergeState === "BLOCKED") return { reason: t("pr.mergeBlocked") }
  if (pr.mergeable !== "MERGEABLE" || !["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(pr.mergeState) || !pr.headSha)
    return { reason: t("pr.mergeChecking") }
  return {}
}
/**
 * @param {WindowContext} ctx @param {Rpc} rpc @param {Tracker} tracker @param {Detail} pr
 * @param {ReturnType<WindowContext["CreateEditor"]>} commitTitle @param {{choices:Method[],method:Method}} saved
 * @param {(method:Method)=>void} remember @returns {Intent}
 */
function mergeIntent(ctx, rpc, tracker, pr, commitTitle, saved, remember) {
  const ui = require("@opencode/ui")
  const { choices } = saved
  let method = saved.method
  let remove = false
  let confirmed = { method, remove, title: "" }
  /** @param {()=>void} refresh */
  async function pick(refresh) {
    const picked = await ctx.services.Menu.OpenAsync({
      anchorKey: "loom-merge-method",
      minWidth: 280,
      items: choices.map((m) => ({
        id: "method-" + m,
        title: methodLabel(m),
        detail: methodHint(m),
        checked: method === m,
      })),
    })
    const next = choices.find((m) => "method-" + m === picked)
    if (!next) return
    method = next
    intent.action = methodLabel(next)
    refresh()
  }
  /** @type {Intent} */
  const intent = {
    title: t("pr.mergeTitle", { number: pr.number }),
    action: methodLabel(method),
    tone: "merge",
    note: withCode("pr.mergeDescription", "base", pr.base),
    context: `Merge ${pr.branch} into ${pr.base}.`,
    options: (refresh) => [
      ...(method === "rebase"
        ? []
        : [
            ui.col({ w: "full", gap: 5 }, [
              ui.text(t("pr.mergeCommitTitle"), { size: 11.5, weight: "medium", opacity: 0.7 }),
              ui.field({ key: "loom-merge-title", editor: commitTitle, w: "full" }),
            ]),
          ]),
      ...(pr.fork
        ? []
        : pr.merge?.deleteBranch
          ? [
              ui.row({ gap: 6, align: "center", opacity: 0.7 }, [
                ui.icon("check-small", { size: 16 }),
                ui.rich(withCode("pr.mergeAutoDeleteBranch", "branch", pr.branch), { size: 12, wrap: true }),
              ]),
            ]
          : canDelete(pr)
            ? [
                ui.checkbox({
                  key: "loom-delete-branch",
                  text: t("pr.mergeDeleteBranch", { branch: pr.branch }),
                  checked: remove,
                  onChange: () => {
                    remove = !remove
                    refresh()
                  },
                }),
              ]
            : []),
    ],
    actionTools: (refresh) =>
      choices.length > 1
        ? [
            ui.box(
              {
                key: "loom-merge-method",
                role: "button",
                focusable: true,
                label: t("pr.mergeMethod"),
                help: t("pr.mergeMethod"),
                w: 30,
                h: 30,
                center: true,
                hover: "#3fb9503d",
                onPress: () => void pick(refresh),
              },
              [ui.icon("chevron-down", { size: 16, color: "status-success" })],
            ),
          ]
        : [],
    // GitHub refuses a merge once the head has moved, but not when the PR has a new base or you switched accounts.
    quickCheck: true,
    quiet: true,
    // Every merge dialog shares the title field, so another one can change it while this merge waits.
    opened: () => commitTitle.SetText(`${pr.title} (#${pr.number})`),
    confirmed: () => {
      confirmed = { method, remove, title: commitTitle.Text() }
    },
    async write() {
      const chosen = confirmed
      const result = await merge(rpc, pr, tracker, chosen.method, chosen.remove, chosen.title)
      if (result && !result.ok) return result
      if (result) remember(chosen.method)
      ctx.services.Toast.Show({
        title: mergeLabel(result ? result.pending || "merged" : "pending", pr.number),
        description: result?.output || undefined,
      })
      return { ok: true, output: "" }
    },
  }
  return intent
}
const UPDATE = "update"
const REOPEN = "reopen"
/**
 * Updates the branch with its base on GitHub.
 * @param {Rpc} rpc @param {Detail} pr @param {Method} method @param {()=>void} remember @returns {Intent}
 */
function updateIntent(rpc, pr, method, remember) {
  return {
    direct: true,
    target: UPDATE,
    title: "Update branch",
    action: "Update branch",
    success: t("pr.updatedToast", { base: pr.base }),
    context: `Bring ${pr.branch} up to date with ${pr.base} on GitHub.`,
    async write(_, latest) {
      if (!latest.canUpdateBranch) throw new Error("Branch or permissions changed. Refresh first.")
      const result = await rpc("githubUpdateBranch", {
        prId: latest.id,
        sha: latest.headSha,
        method: method === "rebase" ? "rebase" : "merge",
      })
      if (result.ok) remember()
      return result
    },
  }
}
/** @param {WindowContext} ctx @param {Rpc} rpc @param {(pr:Detail,intent:Intent)=>void} write @param {Tracker} tracker
 * @param {(pr:Detail)=>void} askBase Drafts a prompt asking the agent to merge the base locally.
 * @param {Parameters<typeof rerun>[4]} started
 * @param {(pr:Detail,proceed:()=>void)=>boolean} outdated Whether the PR has commits to look at before reviewing it, which it
 * then offers. It runs `proceed` if you choose to review them unseen.
 * @param {(pr:Detail,target:string)=>string|undefined} [sending] The action still being sent on a target.
 * @param {ReturnType<typeof busyButtons>} [buttons] */
function decisions(
  ctx,
  rpc,
  write,
  tracker,
  askBase,
  started,
  outdated,
  sending = () => undefined,
  buttons = busyButtons(),
) {
  const ui = require("@opencode/ui")
  const { Store, Sessions, Menu } = ctx.services
  /** @param {string} key */
  const methods = (key) => savedValue(Store, key, { list: /** @type {{repo:string,method:Method}[]} */ ([]) })
  const mergeMethods = methods("mergeMethods"),
    updateMethods = methods("updateMethods")
  const commitTitle = ctx.CreateEditor()
  // Fires when a remembered method changes.
  const changed = ctx.CreateSignal()
  updateMethods.Changed.Connect(() => changed.Fire())
  /** @param {Detail} pr */
  const updating = (pr) => !!sending(pr, UPDATE)
  /** @param {Detail} pr @param {boolean} update */
  function remembered(pr, update) {
    const repo = pr.repo.toLowerCase()
    const saved = (update ? updateMethods : mergeMethods).Get().list.find((v) => v.repo.toLowerCase() === repo)
    /** @type {Method[]} */
    const choices = update ? ["merge", "rebase"] : pr.merge?.methods || []
    return {
      choices,
      method:
        choices.find((m) => m === saved?.method) ||
        // Updating merges the base unless you've picked a rebase, which rewrites the branch.
        (!update && choices.find((m) => m === pr.merge?.defaultMethod)) ||
        choices[0],
    }
  }
  /** @param {Detail} pr @param {boolean} update @param {Method} method */
  function remember(pr, update, method) {
    const store = update ? updateMethods : mergeMethods
    const repo = pr.repo.toLowerCase()
    store.Set({
      list: [...store.Get().list.filter((v) => v.repo.toLowerCase() !== repo), { repo, method }].slice(-100),
    })
  }
  // The behind-base menu: update on GitHub by either method, or ask the agent to merge locally.
  /** @param {Detail} pr @param {string} anchorKey */
  async function updateMenu(pr, anchorKey) {
    const { method } = remembered(pr, true)
    const behind = pr.behindBy ?? 0
    const notRequired = ["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(pr.mergeState)
    const session = Sessions.Routed()?.id
    const can = pr.canUpdateBranch && !!pr.headSha
    const selected = await Menu.OpenAsync({
      anchorKey,
      minWidth: 300,
      items: [
        {
          id: "head",
          title: behind
            ? plural(notRequired ? "pr.behindNotRequired" : "pr.behindCount", behind, { base: pr.base })
            : t("pr.behindNotice", { base: pr.base }),
          enabled: false,
        },
        ...["merge", "rebase"].map((m) => ({
          id: "update-" + m,
          title: t(m === "rebase" ? "pr.updateWithRebase" : "pr.updateWithMerge"),
          detail: t(m === "rebase" ? "pr.updateWithRebaseHint" : "pr.updateWithMergeHint", { base: pr.base }),
          checked: method === m,
          enabled: can,
        })),
        { kind: /** @type {const} */ ("separator") },
        {
          id: "ask",
          title: t("pr.askMergeBaseMenu", { base: pr.base }),
          detail: t("pr.askMergeBaseHint"),
          enabled: Sessions.Routed()?.serverId === "local",
        },
      ],
    })
    if (!selected || session !== Sessions.Routed()?.id || updating(pr)) return
    if (selected === "ask") return askBase(pr)
    if (selected === "update-merge" || selected === "update-rebase")
      update(pr, selected === "update-merge" ? "merge" : "rebase")
  }
  // The split Update button's caret only picks the method it uses next.
  /** @param {Detail} pr @param {string} anchorKey */
  async function chooseUpdate(pr, anchorKey) {
    const { method } = remembered(pr, true)
    const picked = await Menu.OpenAsync({
      anchorKey,
      minWidth: 300,
      items: ["merge", "rebase"].map((m) => ({
        id: "update-" + m,
        title: t(m === "rebase" ? "pr.updateWithRebase" : "pr.updateWithMerge"),
        detail: t(m === "rebase" ? "pr.updateWithRebaseHint" : "pr.updateWithMergeHint", { base: pr.base }),
        checked: method === m,
      })),
    })
    if (picked === "update-merge" || picked === "update-rebase")
      remember(pr, true, picked === "update-merge" ? "merge" : "rebase")
  }
  /** @param {Detail} pr @param {Method} method */
  const update = (pr, method) =>
    write(
      pr,
      updateIntent(rpc, pr, method, () => remember(pr, true, method)),
    )
  /** @param {Detail} pr */
  const mergeDialog = (pr) =>
    write(
      pr,
      mergeIntent(ctx, rpc, tracker, pr, commitTitle, remembered(pr, false), (m) => remember(pr, false, m)),
    )
  /** @param {Detail} pr @param {string} id @param {string} anchorKey */
  function perform(pr, id, anchorKey) {
    if (id === "approve" || id === "request") {
      const review = () => write(pr, decision(rpc, pr, id === "request"))
      return outdated(pr, review) || review()
    }
    if (id === "merge") return mergeDialog(pr)
    if (id === "update") return updateMenu(pr, anchorKey)
    if (id === "ready")
      return write(pr, {
        anyRevision: true,
        title: t("pr.markReadyTitle", { number: pr.number }),
        action: "Mark ready",
        note: t("pr.markReadyDescription"),
        context: "Remove draft status and notify requested reviewers.",
        write(_, next) {
          if (!next.draft || !(next.viewerIsAuthor || next.merge?.canMerge))
            throw new Error("Draft status or permissions changed.")
          return rpc("githubMarkReady", { prId: pr.id })
        },
      })
    const close = id === "close"
    write(pr, {
      anyRevision: true,
      title: close ? t("pr.closeTitle", { number: pr.number }) : "Reopen pull request",
      action: close ? "Close pull request" : "Reopen pull request",
      note: close ? t("pr.closeDescription") : undefined,
      placeholder: close ? t("pr.closeCommentPlaceholder") : undefined,
      target: close ? undefined : REOPEN,
      success: t(close ? "pr.closedToast" : "pr.reopenedToast", { number: pr.number }),
      context: "Optionally include a comment. The branch stays in place.",
      direct: !close,
      draft: close ? { key: id, initial: "", optional: true } : undefined,
      write(body, next) {
        if (!(close ? next.canClose : next.canReopen)) throw new Error("You can no longer change this pull request.")
        return rpc("githubSetPullRequestState", {
          repo: pr.repo,
          number: pr.number,
          state: close ? "closed" : "open",
          comment: body,
        })
      },
    })
  }
  // Approve, Request changes and Merge sit on the author line. Mark ready
  // and Update sit with the blockers, and Close or Reopen in the title row.
  /** @param {Detail} pr @param {string} prefix */
  function header(pr, prefix) {
    const key = prefix + "actions"
    const merging = mergeState(pr, tracker)
    /** @param {"approve"|"request"|"merge"} id @param {string} title @param {string} [reason] */
    const pill = (id, title, reason) => {
      const disabled = reason !== undefined
      const tone =
        id === "approve"
          ? {
              border: /** @type {Color} */ ("#3fb95073"),
              hover: /** @type {Color} */ ("#3fb95024"),
              color: /** @type {Color} */ ("status-success"),
            }
          : id === "merge"
            ? {
                border: /** @type {Color} */ ("#3fb95066"),
                hover: /** @type {Color} */ ("#3fb9503d"),
                color: /** @type {Color} */ ("status-success"),
                fill: /** @type {Color} */ ("#3fb95024"),
              }
            : {
                border: /** @type {Color} */ ("border-base"),
                hover: /** @type {Color} */ ("surface-hover"),
                color: /** @type {Color} */ ("text-muted"),
              }
      return ui.row(
        {
          key: prefix + id,
          role: "button",
          label: title,
          help: disabled ? reason : id === "merge" ? t("pr.mergeHint", { base: pr.base }) : undefined,
          focusable: !disabled,
          align: "center",
          h: 20,
          px: id === "merge" ? 9 : 8,
          gap: 4,
          radius: 10,
          shrink: false,
          border: disabled && id !== "merge" ? "border-weak" : tone.border,
          fill: disabled ? "#8080801f" : tone.fill,
          hover: disabled || id === "request" ? undefined : tone.hover,
          opacity: disabled ? 0.6 : id === "request" ? 0.75 : undefined,
          hoverGroup: true,
          onPress: disabled ? undefined : () => void perform(pr, id, key),
        },
        [
          ...(id === "approve" ? [ui.text("✓", { size: 11.5, color: "status-success" })] : []),
          ui.text(title, {
            size: 11.5,
            weight: id === "merge" ? "medium" : undefined,
            color: disabled ? "text-muted" : tone.color,
            hoverGroupColor: id === "request" ? "status-danger" : undefined,
            noWrap: true,
          }),
        ],
      )
    }
    return [
      ...(canReview(pr) && pr.viewerReview !== "APPROVED" ? [pill("approve", t("pr.approve"))] : []),
      ...(canReview(pr) ? [pill("request", t("pr.requestChanges"))] : []),
      ...(merging ? [pill("merge", t("pr.merge"), merging.reason)] : []),
    ]
  }
  /** @param {Detail} pr @param {string} prefix */
  function stateAction(pr, prefix) {
    const open = pr.state === "OPEN" && pr.canClose
    const reopen = pr.state === "CLOSED" && pr.canReopen
    return [
      ...(open || reopen
        ? [
            buttons.of(prKey(pr)).icon({
              key: prefix + (open ? "close" : "reopen"),
              busy: reopen && !!sending(pr, REOPEN),
              icon: open ? "opencode-worktree-sidebar:loom-pr-closed" : "opencode-worktree-sidebar:loom-pr",
              label: t(open ? "pr.close" : "pr.reopen"),
              help: t(open ? "pr.close" : "pr.reopen"),
              size: "small",
              variant: "ghost-muted",
              onPress: () => void perform(pr, open ? "close" : "reopen", prefix + (open ? "close" : "reopen")),
            }),
          ]
        : []),
    ]
  }
  /** @param {Detail} pr @param {number} [job] */
  function checks(pr, job) {
    if (pr.state !== "OPEN" || !pr.merge?.canMerge) return []
    const button = (/** @type {boolean} */ failed) => {
      const intent = rerun(rpc, pr, failed, job, started)
      const busy = !!intent.target && !!sending(pr, intent.target)
      if (job)
        return buttons.of(prKey(pr)).icon({
          key: "loom-rerun-" + job,
          busy,
          icon: "refresh",
          label: intent.action,
          help: intent.action,
          size: "small",
          variant: "ghost-muted",
          onPress: () => write(pr, intent),
        })
      return buttons.of(prKey(pr)).button({
        busy,
        key: "loom-rerun-" + (failed ? "failed" : "all"),
        text: intent.action,
        help: t(failed ? "pr.rerunFailedHint" : "pr.rerunAllHint"),
        size: "small",
        icon: "refresh",
        variant: "ghost",
        onPress: () => write(pr, intent),
      })
    }
    if (job) return [button(false)]
    return [...(runs(pr, true).length ? [button(true)] : []), ...(runs(pr, false).length ? [button(false)] : [])]
  }
  return {
    header,
    stateAction,
    checks,
    perform,
    updateMenu,
    chooseUpdate,
    remembered,
    update: (/** @type {Detail} */ pr, /** @type {Method} */ method) => void (updating(pr) || update(pr, method)),
    updating,
    changed,
  }
}
module.exports = { decisions, decision, merge, rerun, canReview, runs, mergeState, mergeIntent }
