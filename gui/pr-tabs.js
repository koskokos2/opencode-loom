const ui = require("@opencode/ui")
const { tabs } = require("./pr-reading")

/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {ReturnType<typeof import("./pr-conversations").conversations>} Comments */

/** @param {Detail} pr @param {Comments} comments */
function tabDetails(pr, comments) {
  const total = pr.conversation.length
  const unread = comments.unread(pr).size
  const checks = pr.checkItems
  const passing = checks.filter((c) => c.status === "pass").length
  const failed =
    checks.some((c) => c.status === "fail" || c.status === "cancelled") ||
    (!checks.length && (pr.checks === "FAILURE" || pr.checks === "ERROR"))
  return [
    {
      icon: "opencode-worktree-sidebar:loom-threads",
      count: String(pr.threads.filter((t) => !t.resolved).length),
      fresh: comments.fresh(pr).size > 0,
    },
    { icon: "comment", count: unread ? `${total - unread}/${total}` : total ? String(total) : "", fresh: !!unread },
    {
      icon: "circle-check",
      count: checks.length ? `${passing}/${checks.length}` : "",
      failed,
      pending:
        !failed &&
        (passing < checks.length || (!checks.length && (pr.checks === "PENDING" || pr.checks === "EXPECTED"))),
    },
    { icon: "file-document", count: "" },
  ]
}

/** @param {string} prefix @param {string} tab @param {Detail} pr @param {Comments} comments
 * @param {boolean} narrow @param {(name:string)=>void} select */
function sectionTabs(prefix, tab, pr, comments, narrow, select) {
  const details = tabDetails(pr, comments)
  return ui.row({ w: "full", gap: 4, wrap: true, role: "group", label: "Pull request sections" }, [
    ui.box({ pin: { left: 0, right: 0, bottom: 0 }, h: 1, fill: "border-weak" }, []),
    ...tabs.map((name, i) => {
      const { icon, count, fresh, failed, pending } = details[i]
      const active = tab === name
      const label = count ? `${name} · ${count}` : name
      const color = active ? "text-strong" : "text-muted"
      return ui.row(
        {
          key: prefix + name.toLowerCase(),
          role: "tab",
          selected: active,
          fill: "#00000000",
          label,
          help: narrow ? label : undefined,
          focusable: true,
          hoverGroup: true,
          align: "center",
          h: 30,
          px: narrow ? 7 : 6,
          gap: 5,
          onPress: () => select(name),
        },
        [
          ...(fresh || failed
            ? [ui.box({ w: 6, h: 6, radius: 3, fill: failed ? "status-danger" : "#4f94f4" }, [])]
            : []),
          ...(pending ? [ui.loader({ size: 10 })] : []),
          narrow
            ? ui.icon(icon, { size: 16, color, hoverGroupColor: "text-strong" })
            : ui.text(name, { size: 12.5, weight: "medium", color, hoverGroupColor: "text-strong" }),
          ...(count ? [ui.text(count, { size: 11, color: "text-weak" })] : []),
          ...(active ? [ui.box({ pin: { left: 0, right: 0, bottom: 0 }, h: 2, fill: "#4f94f4" }, [])] : []),
        ],
      )
    }),
  ])
}
module.exports = { sectionTabs }
