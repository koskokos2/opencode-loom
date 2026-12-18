const { savedValue } = require("./stores")
const { labels } = require("./pr-merges")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {import("./pr-write").Intent} Intent */
/** @typedef {ReturnType<typeof import("./pr-merges").mergeTracker>} Tracker */
/** @typedef {"merge"|"squash"|"rebase"} Method */
/** @param {Detail} pr */
function canReview(pr) {
  return pr.state === "OPEN" && !pr.viewerIsAuthor && pr.author !== pr.viewer && !!pr.headSha
}
/** @param {Detail} pr */
function canMerge(pr) {
  return (
    pr.state === "OPEN" &&
    !pr.draft &&
    !!pr.headSha &&
    !!pr.merge?.canMerge &&
    !pr.merge.pending &&
    !!pr.merge.methods.length &&
    pr.mergeable !== "CONFLICTING" &&
    pr.mergeState !== "DIRTY"
  )
}
/** @param {Detail} pr */
function canDelete(pr) {
  return !pr.fork && !pr.merge?.deleteBranch && !!pr.branch && pr.branch !== pr.base
}
/** @param {Rpc} rpc @param {Detail} pr @param {boolean} request @returns {Intent} */
function decision(rpc, pr, request) {
  const action = request ? "Request changes" : "Approve"
  const target = { repo: pr.repo, number: pr.number, sha: pr.headSha }
  return {
    title: action,
    action,
    context: `${pr.title}\nAny pending review comments on this revision will be submitted.`,
    draft: request ? { key: "request:" + pr.headSha, initial: "" } : undefined,
    write(body, next) {
      if (!canReview(next) || next.viewerReview !== pr.viewerReview || (!request && next.viewerReview === "APPROVED"))
        throw new Error("Review status changed. Refresh the pull request.")
      return request ? rpc("githubRequestChanges", { ...target, body }) : rpc("githubApprovePullRequest", target)
    },
  }
}
/** @param {Rpc} rpc @param {Detail} pr @param {Tracker} tracker @param {Method} method @param {boolean} remove @param {string} title */
async function merge(rpc, pr, tracker, method, remove, title) {
  const prior = tracker.find(pr)
  if (prior && prior.state !== "failed")
    throw new Error("A merge is already recorded. Check Inbox before trying again.")
  if (!canMerge(pr) || !pr.merge?.methods.includes(method) || (remove && !canDelete(pr)))
    throw new Error("Merge options changed. Refresh the pull request.")
  try {
    const result = await rpc("githubMergePullRequest", {
      repo: pr.repo,
      number: pr.number,
      sha: pr.headSha,
      method,
      ...(title.trim() && method !== "rebase" ? { title } : {}),
      ...(remove ? { branch: pr.branch, deleteBranch: true } : {}),
    })
    if (result.ok) tracker.record(pr, result.pending || "merged")
    return result
  } catch {
    tracker.record(pr, "pending")
    throw new Error("GitHub’s response was lost. Check Inbox and refresh before trying again.")
  }
}
/** @param {Detail} pr @param {boolean} failed */
function runs(pr, failed) {
  return Array.from(
    new Set(
      pr.checkItems.flatMap((c) =>
        c.runId && (!failed || c.status === "fail" || c.status === "cancelled") ? [c.runId] : [],
      ),
    ),
  ).sort((a, b) => a - b)
}
/** @param {Rpc} rpc @param {Detail} pr @param {boolean} failed @param {number} [job] @returns {Intent} */
function rerun(rpc, pr, failed, job) {
  const ids = runs(pr, failed)
  const action = job ? "Re-run job" : failed ? "Re-run failed" : "Re-run all"
  return {
    action,
    title: action,
    context: job
      ? `Restart ${pr.checkItems.find((c) => c.jobId === job)?.name}.`
      : `Restart ${failed ? "unsuccessful" : "all"} jobs in ${ids.length} workflow runs.`,
    write(_, latest) {
      if (
        !latest.merge?.canMerge ||
        (job
          ? !latest.checkItems.some((c) => c.jobId === job && c.status !== "pending")
          : !ids.length || ids.join() !== runs(latest, failed).join())
      )
        throw new Error("The checks changed. Refresh and try again.")
      return rpc("githubRerunChecks", job ? { repo: pr.repo, job } : { repo: pr.repo, runs: ids, failed })
    },
  }
}
/** @param {WindowContext} ctx @param {Rpc} rpc @param {(pr:Detail,intent:Intent)=>void} write @param {Tracker} tracker */
function decisions(ctx, rpc, write, tracker) {
  const ui = require("@opencode/ui")
  const { Store, Sessions, Menu } = ctx.services
  /** @param {string} key */
  const methods = (key) => savedValue(Store, key, { list: /** @type {{repo:string,method:Method}[]} */ ([]) })
  const mergeMethods = methods("mergeMethods"),
    updateMethods = methods("updateMethods")
  /** @param {Detail} pr @param {boolean} updating */
  function choose(pr, updating) {
    const store = updating ? updateMethods : mergeMethods
    const repo = pr.repo.toLowerCase()
    const saved = store.Get().list.find((v) => v.repo.toLowerCase() === repo)
    /** @type {Method[]} */
    const choices = updating ? ["merge", "rebase"] : pr.merge?.methods || []
    let method =
      choices.find((m) => m === saved?.method) || choices.find((m) => m === pr.merge?.defaultMethod) || choices[0]
    let remove = false
    const action = updating ? "Update branch" : "Merge"
    write(pr, {
      title: action,
      action,
      context: updating
        ? `Bring ${pr.branch} up to date with ${pr.base} on GitHub.`
        : `Merge ${pr.branch} into ${pr.base}. GitHub may queue this request.${pr.merge?.deleteBranch ? " This repository deletes merged branches automatically." : ""}`,
      options: (update) => [
        ui.row(
          { gap: 6, wrap: true, w: "full" },
          choices.map((m) =>
            ui.button({
              key: "loom-method-" + m,
              text: m === "squash" ? "Squash" : m === "merge" ? "Merge" : "Rebase",
              size: "small",
              pressed: method === m,
              variant: method === m ? "neutral" : "ghost-muted",
              onPress: () => {
                method = m
                update()
              },
            }),
          ),
        ),
        ...(!updating && canDelete(pr)
          ? [
              ui.button({
                key: "loom-delete-branch",
                text: `${remove ? "☑" : "☐"} Delete ${pr.branch} after confirmed merge`,
                pressed: remove,
                onPress: () => {
                  remove = !remove
                  update()
                },
              }),
            ]
          : []),
      ],
      async write(_, latest) {
        let result
        if (updating) {
          if (!latest.canUpdateBranch || method === "squash" || latest.baseSha !== pr.baseSha)
            throw new Error("Branch or permissions changed. Refresh first.")
          result = await rpc("githubUpdateBranch", { prId: latest.id, sha: latest.headSha, method })
        } else {
          if (
            latest.baseSha !== pr.baseSha ||
            latest.merge?.deleteBranch !== pr.merge?.deleteBranch ||
            latest.checks !== pr.checks ||
            latest.review !== pr.review ||
            latest.mergeState !== pr.mergeState
          )
            throw new Error("The merge target changed. Refresh first.")
          result = await merge(
            rpc,
            latest,
            tracker,
            method,
            remove,
            method === "squash" ? `${pr.title} (#${pr.number})` : "",
          )
        }
        if (result.ok)
          store.Set({
            list: [...store.Get().list.filter((v) => v.repo.toLowerCase() !== repo), { repo, method }].slice(-100),
          })
        return result
      },
    })
  }
  /** @param {Detail} pr @param {string} anchorKey */
  async function menu(pr, anchorKey) {
    const session = Sessions.Routed()?.id
    const items = []
    const tracked = tracker.find(pr)
    if (pr.draft && pr.state === "OPEN" && (pr.viewerIsAuthor || pr.merge?.canMerge))
      items.push({ id: "ready", title: "Mark ready" })
    if (canReview(pr)) {
      if (pr.viewerReview !== "APPROVED") items.push({ id: "approve", title: "Approve" })
      items.push({ id: "request", title: "Request changes" })
    }
    if (pr.state === "OPEN" && pr.canUpdateBranch && pr.headSha) items.push({ id: "update", title: "Update branch" })
    if (canMerge(pr) && (!tracked || tracked.state === "failed")) items.push({ id: "merge", title: "Merge" })
    if (pr.state === "OPEN" && pr.canClose) items.push({ id: "close", title: "Close pull request" })
    if (pr.state === "CLOSED" && pr.canReopen) items.push({ id: "reopen", title: "Reopen pull request" })
    if (!items.length) return ctx.services.Toast.Show({ title: "No review actions available" })
    const id = await Menu.OpenAsync({ anchorKey, items })
    if (!id || session !== Sessions.Routed()?.id) return
    if (id === "approve" || id === "request") return write(pr, decision(rpc, pr, id === "request"))
    if (id === "merge" || id === "update") return choose(pr, id === "update")
    if (id === "ready")
      return write(pr, {
        title: "Ready for review?",
        action: "Mark ready",
        context: "Remove draft status and notify requested reviewers.",
        write(_, next) {
          if (!next.draft || !(next.viewerIsAuthor || next.merge?.canMerge))
            throw new Error("Draft status or permissions changed.")
          return rpc("githubMarkReady", { prId: pr.id })
        },
      })
    const close = id === "close"
    write(pr, {
      title: close ? "Close pull request" : "Reopen pull request",
      action: close ? "Close pull request" : "Reopen pull request",
      danger: close,
      context: "Optionally include a comment. The branch stays in place.",
      draft: { key: id, initial: "", optional: true },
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
  /** @param {Detail} pr @param {string} prefix */
  function header(pr, prefix) {
    const key = prefix + "actions"
    const state = tracker.find(pr)?.state || pr.merge?.pending
    return [
      ui.button({ key, text: "Actions", size: "small", onPress: () => void menu(pr, key) }),
      ...(state ? [ui.text(labels[state], { size: 12, color: "text-muted" })] : []),
    ]
  }
  /** @param {Detail} pr @param {number} [job] */
  function checks(pr, job) {
    if (!pr.merge?.canMerge) return []
    const button = (/** @type {boolean} */ failed) => {
      const intent = rerun(rpc, pr, failed, job)
      return ui.button({
        key: "loom-rerun-" + (job || (failed ? "failed" : "all")),
        text: intent.action,
        size: "small",
        onPress: () => write(pr, intent),
      })
    }
    if (job) return [button(false)]
    return [...(runs(pr, true).length ? [button(true)] : []), ...(runs(pr, false).length ? [button(false)] : [])]
  }
  return { header, checks }
}
module.exports = { decisions, decision, merge, rerun, canMerge, canReview, runs }
