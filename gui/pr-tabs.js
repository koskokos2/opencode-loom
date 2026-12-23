const ui = require("@opencode/ui")
const { tabs } = require("./pr-reading")
const { warningKind } = require("./generated/bot-comments")
const { threadWaitsForViewer } = require("./generated/threads")
const { rule, t } = require("./pr-parts")

/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {ReturnType<typeof import("./pr-conversations").conversations>} Comments */
/** @typedef {{icon:IconName,count:string,dot?:{color:Color,help:string},pending?:boolean,help?:string}} Tab */

/** @param {Detail} pr @param {Comments} comments @returns {Tab[]} */
function tabDetails(pr, comments) {
  const total = pr.conversation.length
  const unread = comments.unread(pr)
  const checks = pr.checkItems
  const passing = checks.filter((c) => c.status === "pass").length
  const unloaded = pr.missing?.checks ?? 0
  const allChecks = checks.length + unloaded
  const failed =
    checks.some((c) => c.status === "fail" || c.status === "cancelled") ||
    (!!unloaded && (pr.checks === "FAILURE" || pr.checks === "ERROR"))
  const waiting = pr.threads.filter((th) => !th.resolved && threadWaitsForViewer(pr, th)).length
  const fresh = comments.fresh(pr).size
  const warning = pr.conversation.some((c) => unread.has(c.id) && warningKind(c.body, c.isBot))
  return [
    {
      icon: "opencode-worktree-sidebar:loom-threads",
      count: pr.threads.filter((th) => !th.resolved).length + (pr.missing?.threads ? "+" : ""),
      dot:
        waiting || fresh
          ? {
              color: "#4f94f4",
              help: waiting
                ? `${waiting} review ${waiting === 1 ? "thread" : "threads"} waiting for you`
                : t("pr.newThreadComments"),
            }
          : undefined,
    },
    {
      icon: "comment",
      count: unread.size ? `${total - unread.size}/${total}` : total ? String(total) : "",
      dot: unread.size
        ? warning
          ? { color: "status-danger", help: t("pr.unreadWarning") }
          : { color: "#4f94f4", help: t("pr.readProgress", { read: total - unread.size, total }) }
        : undefined,
      help: unread.size ? t("pr.readProgress", { read: total - unread.size, total }) : undefined,
    },
    {
      icon: "circle-check",
      count: checks.length ? `${passing}/${allChecks}` : "",
      dot: failed ? { color: "status-danger", help: "" } : undefined,
      pending:
        !failed &&
        (passing < checks.length ||
          ((!checks.length || !!unloaded) && (pr.checks === "PENDING" || pr.checks === "EXPECTED"))),
    },
    { icon: "file-document", count: "" },
  ]
}

// Rune's `selected` always draws the surface-selected fill, so the active
// tab is marked only by its underline and text colour.
/** @param {string} prefix @param {string} tab @param {Detail} pr @param {Comments} comments
 * @param {boolean} narrow @param {(name:string)=>void} select */
function sectionTabs(prefix, tab, pr, comments, narrow, select) {
  const details = tabDetails(pr, comments)
  return ui.row({ w: "full", gap: 4, px: 10, shrink: false, role: "group", label: "Pull request sections" }, [
    rule("bottom"),
    ...tabs.flatMap((name, i) => {
      if (name === "Description" && !pr.description.trim()) return []
      const { icon, count, dot, pending, help } = details[i]
      const active = tab === name
      const label = count ? `${name} · ${count}` : name
      const color = active ? "text-base" : "text-muted"
      return [
        ui.row(
          {
            key: prefix + name.toLowerCase(),
            role: "tab",
            label,
            help: [narrow && name, help].filter(Boolean).join(" · ") || undefined,
            focusable: true,
            hoverGroup: true,
            align: "center",
            h: 34,
            px: narrow ? 7 : 6,
            gap: 5,
            shrink: false,
            onPress: () => select(name),
          },
          [
            ...(dot ? [ui.box({ w: 6, h: 6, radius: 3, fill: dot.color, help: dot.help || undefined }, [])] : []),
            ...(pending ? [ui.box({ help: "Checks running" }, [ui.loader({ size: 8 })])] : []),
            narrow
              ? ui.icon(icon, { size: 16, color, hoverGroupColor: "text-base" })
              : ui.text(name, { size: 12.5, weight: "medium", color, hoverGroupColor: "text-base" }),
            ...(count ? [ui.text(count, { size: 11, mt: 2, color, hoverGroupColor: "text-base", opacity: 0.65 })] : []),
            ...(active ? [ui.box({ pin: { left: 0, right: 0, bottom: 0 }, h: 2, fill: "#4f94f4" }, [])] : []),
          ],
        ),
      ]
    }),
  ])
}
module.exports = { sectionTabs, tabDetails }
