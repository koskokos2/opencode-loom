const { prKey } = require("./generated/pr-queue")
const { followsOther, onPrBranch } = require("./pr-repo")

/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {"changes"|"pending"|"draft"} Dot */
/** @typedef {{ahead?:number,behind?:number}} Distance */
/** @typedef {{id:string,label:string,severe:boolean,dot:Dot,text:UiNode,actions:UiNode[]}} Blocker */

/** @type {Record<Dot, Color>} */
const dots = { changes: "status-danger", pending: "status-warning", draft: "text-faint" }

/** @param {Detail} pr @param {GitState|undefined} git
 * @param {string|null} [origin] The repository of the folder's `origin`, null while it isn't known. */
function wrongBranch(pr, git, origin) {
  if (pr.state !== "OPEN" || !git?.branch || git.head === pr.headSha) return ""
  if (origin === null && git.branch === pr.branch) return ""
  return onPrBranch(pr, git, origin ?? undefined) ? "" : git.branch
}

// The routed folder is on the PR's branch but behind the PR's head. Local
// commits that are not on the upstream mean the folder is ahead, not behind.
// Without an upstream, as `gh pr checkout` leaves a fork's branch, `distance`
// counts against the PR's head instead.
/** @param {Detail} pr @param {GitState|undefined} git @param {Distance} [distance] @param {string|null} [origin] */
function unpulled(pr, git, distance, origin) {
  if (pr.state !== "OPEN" || !git?.head || !pr.headSha || git.head === pr.headSha) return
  if (wrongBranch(pr, git, origin) || followsOther(pr, git.upstream)) return
  const counts = git.upstream ? git : distance
  if (!counts || ((counts.ahead ?? 0) > 0 && !counts.behind)) return
  return { count: counts.behind ?? 0 }
}
/** Reads how far a folder with no upstream is from its PR's head, once per pair of commits.
 * @param {Rpc} rpc @param {()=>void} change */
function headDistances(rpc, change) {
  /** @type {Map<string,Distance|undefined>} */
  const known = new Map()
  /** @param {string} directory @param {GitState|undefined} git @param {Detail} pr @param {string|null} [origin] */
  return (directory, git, pr, origin) => {
    if (pr.state !== "OPEN" || !git?.head || git.upstream || !pr.headSha || git.head === pr.headSha) return
    if (wrongBranch(pr, git, origin)) return
    const key = [directory, git.head, pr.headSha].join("\n")
    if (!known.has(key)) {
      known.set(key, undefined)
      if (known.size > 50) known.delete(known.keys().next().value || "")
      void rpc("gitCompare", { directory, sha: pr.headSha })
        .then(({ ahead, behind }) => {
          known.set(key, { ahead, behind })
          change()
        })
        .catch(() => {})
    }
    return known.get(key)
  }
}

/**
 * @param {{
 *   pr: Detail, prefix: string, error: string, loading: boolean, git: GitState|undefined,
 *   reload: () => void, checkout: () => void, pull: () => void, showChecks: () => void, otherRepo: boolean, origin?: string|null, distance?: Distance,
 *   agent: (source: "ci"|"conflicts") => UiNode[], perform: (id: string, anchorKey: string) => void,
 *   reviews: ReturnType<typeof import("./pr-decisions").decisions>, askBase: () => void, canAsk: boolean,
 *   open: Set<string>, change: () => void, buttons: ReturnType<typeof import("./busy-buttons").busyButtons>, preparing?: string,
 * }} input
 */
function blockerBand(input) {
  const ui = require("@opencode/ui")
  const { loadError, notLoaded, plural, rule, t } = require("./pr-parts")
  const { pr, prefix, git } = input
  /** @param {string} text */
  const label = (text) => ui.text(text, { size: 12, color: "text-muted", minW: 0, shrink: true, wrap: true })
  /** @param {string} key @param {string} text @param {()=>void} onPress @param {{icon?:IconName,busy?:boolean,disabled?:boolean,help?:string}} [options] */
  const action = (key, text, onPress, options = {}) =>
    input.buttons.button({
      key,
      text,
      size: "small",
      variant: "ghost",
      icon: options.icon,
      help: options.help,
      busy: options.busy,
      disabled: options.disabled,
      onPress,
    })
  /** @param {Blocker} item @param {number} i @param {boolean} summarised */
  const row = (item, i, summarised) =>
    ui.row({ w: "full", minH: 32, pl: 16, pr: 10, pt: i || summarised ? 5 : 4, pb: 4, gap: 8, align: "center" }, [
      ...(i || summarised ? [rule("top")] : []),
      ui.box({ w: 6, h: 6, radius: 3, fill: dots[item.dot], shrink: false }, []),
      item.text,
      ...item.actions,
      ui.box({ grow: 1 }, []),
    ])
  const live = pr.state === "OPEN"
  /** @type {Blocker[]} */
  const items = []
  if (input.error) {
    items.push({
      id: "error",
      label: t("pr.blocker.error"),
      severe: true,
      dot: "changes",
      text: label(loadError(input.error)),
      actions: [action(prefix + "retry", t("pr.retry"), input.reload, { icon: "refresh", busy: input.loading })],
    })
  }
  const current = wrongBranch(pr, git, input.origin)
  if (current)
    items.push({
      id: "branch",
      label: t("pr.blocker.branch"),
      severe: false,
      dot: "pending",
      text: label(t("pr.otherBranchShort", { current, branch: current === pr.branch ? pr.localBranch : pr.branch })),
      // A folder of another repository can't check out this PR's branch.
      actions: input.otherRepo ? [] : [action(prefix + "checkout", t("pr.checkout"), input.checkout)],
    })
  const behind = input.otherRepo ? undefined : unpulled(pr, git, input.distance, input.origin)
  if (behind)
    items.push({
      id: "unpulled",
      label: t("pr.blocker.unpulled"),
      severe: false,
      dot: "pending",
      text: label(behind.count ? plural("pr.unpulled", behind.count) : t("pr.unpulledUnknown")),
      actions: [action(prefix + "pull", "Pull", input.pull)],
    })
  if (live && pr.mergeState === "BEHIND" && pr.mergeable !== "CONFLICTING") {
    const { method } = input.reviews.remembered(pr, true)
    const hint = t(method === "rebase" ? "pr.updateWithRebaseHint" : "pr.updateWithMergeHint", { base: pr.base })
    items.push({
      id: "behind",
      label: t("pr.blocker.behind"),
      severe: false,
      dot: "pending",
      text: label(t("pr.behindNotice", { base: pr.base })),
      actions: [
        ...(pr.canUpdateBranch && pr.headSha && pr.id
          ? [
              ui.row({ radius: 6, border: "border-base", align: "center", shrink: false }, [
                action(
                  prefix + "update",
                  t(method === "rebase" ? "pr.updateWithRebase" : "pr.updateWithMerge"),
                  () => input.reviews.update(pr, method),
                  { icon: "refresh", help: hint, busy: input.reviews.updating(pr) },
                ),
                ui.box({ w: 1, h: "full", fill: "border-base" }, []),
                ui.box(
                  {
                    key: prefix + "update-method",
                    role: "button",
                    focusable: true,
                    label: t("pr.updateMethod"),
                    help: t("pr.updateMethod"),
                    w: 20,
                    h: "full",
                    center: true,
                    hover: input.reviews.updating(pr) ? undefined : "surface-hover",
                    opacity: input.reviews.updating(pr) ? 0.5 : undefined,
                    onPress: input.reviews.updating(pr)
                      ? undefined
                      : () => void input.reviews.chooseUpdate(pr, prefix + "update-method"),
                  },
                  [ui.icon("chevron-down", { size: 14, color: "text-muted" })],
                ),
              ]),
            ]
          : []),
        action(prefix + "ask-base", t("pr.askMergeBase"), input.askBase, {
          icon: "opencode-worktree-sidebar:loom-fix",
          help: t("pr.askMergeBaseHint"),
          busy: input.preparing === prefix + "ask-base",
          disabled: !input.canAsk,
        }),
      ],
    })
  }
  if (live && pr.mergeable === "CONFLICTING")
    items.push({
      id: "conflicts",
      label: t("pr.blocker.conflicts"),
      severe: true,
      dot: "changes",
      text: label(t("pr.conflictNotice", { base: pr.base })),
      actions: input.agent("conflicts"),
    })
  const checks = pr.checkItems
  const failing = checks.filter((c) => c.status === "fail").length
  const cancelled = checks.filter((c) => c.status === "cancelled").length
  const unloaded = pr.missing?.checks ?? 0
  const elsewhere = !!unloaded && !failing && !cancelled && (pr.checks === "FAILURE" || pr.checks === "ERROR")
  if (live && (failing || cancelled || elsewhere)) {
    const vars = { passed: checks.filter((c) => c.status === "pass").length, total: checks.length + unloaded }
    items.push({
      id: "checks",
      // The summary counts failures only; a row for cancelled checks still shows.
      label: elsewhere ? "Checks" : failing ? plural("pr.blocker.checks", failing) : "",
      severe: true,
      dot: "changes",
      text: ui.frame(
        {
          key: prefix + "failing-checks",
          role: "button",
          focusable: true,
          hoverGroup: true,
          minW: 0,
          shrink: true,
          onPress: input.showChecks,
        },
        [
          ui.text(
            elsewhere
              ? `Checks are failing on GitHub. ${notLoaded(pr, "checks")}`
              : failing
                ? plural("pr.checksFailing", failing, vars)
                : plural("pr.checksCancelled", cancelled, vars),
            { size: 12, color: "text-muted", hoverGroupColor: "text-base", wrap: true },
          ),
        ],
      ),
      actions: [...(failing ? input.agent("ci") : []), ...input.reviews.checks(pr)],
    })
  }
  if (live && pr.draft)
    items.push({
      id: "draft",
      label: t("pr.blocker.draft"),
      severe: false,
      dot: "draft",
      text: label(t("pr.draftNotice")),
      actions:
        pr.viewerIsAuthor || pr.merge?.canMerge
          ? [action(prefix + "ready", t("pr.markReady"), () => input.perform("ready", prefix + "ready"))]
          : [],
    })
  if (!items.length) return []
  const key = prKey(pr)
  const many = items.length > 1
  const expanded = !many || input.open.has(key)
  const severe = items.some((item) => item.severe)
  const names = items.flatMap((item) => (item.label ? [item.label] : []))
  return [
    ui.col({ key: prefix + "blockers", w: "full", fill: "#80808007", shrink: false }, [
      rule("top"),
      rule("bottom"),
      ...(many
        ? [
            ui.row(
              {
                key: prefix + "blocker-summary",
                role: "button",
                label: `${t("pr.blockersSummary", { count: items.length })}: ${names.join(", ")}`,
                focusable: true,
                w: "full",
                h: 30,
                pl: 16,
                pr: 12,
                gap: 8,
                align: "center",
                hover: "surface-hover",
                hoverGroup: true,
                onPress: () => {
                  if (!input.open.delete(key)) input.open.add(key)
                  input.change()
                },
              },
              [
                ui.box({ w: 6, h: 6, radius: 3, fill: dots[severe ? "changes" : "pending"] }, []),
                ui.rich(
                  [
                    { text: t("pr.blockersSummary", { count: items.length }), weight: "medium", color: "text-base" },
                    { text: " · ", color: "text-faint" },
                    { text: names.join(", ") },
                  ],
                  { size: 12, color: "text-muted", hoverGroupColor: "text-base", grow: 1, minW: 0, truncate: true },
                ),
                ui.icon(expanded ? "chevron-down" : "chevron-right", {
                  size: 16,
                  color: "text-muted",
                  hoverGroupColor: "text-base",
                }),
              ],
            ),
          ]
        : []),
      ...(expanded ? items.map((item, i) => row(item, i, many)) : []),
    ]),
  ]
}
module.exports = { blockerBand, wrongBranch, unpulled, headDistances }
