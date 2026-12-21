const ui = require("@opencode/ui")
const { relativeTime } = require("./generated/agent-activity")
const { githubLink } = require("./pr-markdown")

// Match src/pr-panel/avatar.tsx's initials and hsl(hue 40% 46%). Virtual
// rows draw these locally, including when the avatar URL is missing.
/** @param {string} login @param {string} [url] @param {number} [size] */
function avatar(login, url, size = 20) {
  let hash = 0
  for (const char of login) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const hue = hash % 360
  /** @param {number} n */
  function channel(n) {
    const k = (n + hue / 30) % 12
    const light = 0.46 - 0.184 * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(255 * light)
      .toString(16)
      .padStart(2, "0")
  }
  const initials =
    login
      .replace(/\[bot\]$/, "")
      .split(/[-_.\s&/]+/)
      .filter(Boolean)
      .map((part) => part[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "?"
  const fallback = () =>
    ui.box({ w: size, h: size, radius: size / 2, center: true, fill: `#${channel(0)}${channel(8)}${channel(4)}` }, [
      ui.text(initials, { size: size * 0.475, weight: "semibold", color: "#ffffff" }),
    ])
  if (!url || !/^https:\/\/avatars\.githubusercontent\.com\/[\w./?=&%-]+$/i.test(url)) return fallback()
  return ui.image({ src: url, w: size, h: size, radius: size / 2, fit: "cover", label: "Avatar: " + login }, [
    fallback(),
  ])
}

/** @param {WindowContext} ctx @param {{id:string,url:string,author:string,avatarUrl?:string,created:number,isBot:boolean,role?:string,pending?:boolean}} c
 * @param {boolean} fresh @param {UiNode[]} [tools] @param {boolean} [virtual] */
function authorRow(ctx, c, fresh, tools = [], virtual = false) {
  const age = c.created ? relativeTime(c.created, ctx.services.System.Now()) : ""
  return ui.row({ w: "full", gap: 8, align: "center" }, [
    avatar(c.author, virtual ? undefined : c.avatarUrl),
    ...(fresh
      ? [ui.box({ pin: { left: 15, top: 1 }, w: 7, h: 7, radius: 4, fill: "#4f94f4", border: "bg-base" }, [])]
      : []),
    ui.text("@" + c.author, { size: 12, weight: "semibold", truncate: true, minW: 0, help: c.author }),
    ...(c.role || c.isBot || c.pending
      ? [
          ui.box({ px: 5, radius: 4, border: "border-weak" }, [
            ui.text(c.pending ? "Pending" : c.role || "Bot", { size: 10, color: c.isBot ? "#b88cff" : "text-muted" }),
          ]),
        ]
      : []),
    ...(githubLink(c.url)
      ? [
          ui.frame(
            {
              key: "loom-comment-link-" + c.id,
              role: "button",
              focusable: true,
              help: "Open comment on GitHub",
              label: "Open comment on GitHub",
              hoverGroup: true,
              minW: 0,
              h: 20,
              justify: "center",
              onPress: () => ctx.services.System.OpenExternal(c.url),
            },
            [ui.text(`${age} ↗`, { size: 11.5, color: "text-weak", hoverGroupColor: "text-strong", truncate: true })],
          ),
        ]
      : [ui.text(age, { size: 11.5, color: "text-weak", minW: 0, truncate: true })]),
    ui.box({ grow: 1 }, []),
    ...tools,
  ])
}

/** @param {UiNode} header @param {UiNode[]} body @param {number} [inset] */
function commentRow(header, body, inset = 28) {
  return ui.col({ w: "full", px: 6, py: 4, gap: 4 }, [
    ui.box({ pin: { top: 0, left: inset + 6, right: 6 }, h: 1, fill: "border-weak" }, []),
    header,
    ui.col({ w: "full", pl: inset, gap: 4 }, body),
  ])
}
/** @param {WindowContext} ctx @param {import("./pr-history").Detail} pr @param {string} prefix */
function byline(ctx, pr, prefix) {
  const now = ctx.services.System.Now()
  const url = pr.authorProfile?.url
  const label = "@" + pr.author
  const ready =
    pr.state === "OPEN" &&
    !pr.draft &&
    pr.mergeState === "CLEAN" &&
    pr.mergeable !== "CONFLICTING" &&
    pr.review !== "CHANGES_REQUESTED" &&
    pr.review !== "REVIEW_REQUIRED" &&
    pr.checks !== "FAILURE" &&
    pr.checks !== "ERROR" &&
    !pr.checkItems.some((c) => c.status === "fail")
  const help = [pr.authorProfile?.name || label, pr.created && `Opened ${relativeTime(pr.created, now)}`]
    .filter(Boolean)
    .join(" · ")
  const name = ui.text(label, {
    size: 12,
    color: "text-muted",
    hoverGroupColor: "text-strong",
    truncate: true,
    minW: 0,
    help,
  })
  return [
    avatar(pr.author, pr.authorProfile?.avatarUrl),
    url && githubLink(url)
      ? ui.row(
          {
            key: prefix + "author",
            role: "button",
            label,
            help,
            focusable: true,
            hoverGroup: true,
            minW: 0,
            onPress: () => ctx.services.System.OpenExternal(url),
          },
          [name],
        )
      : name,
    ui.text(
      [pr.updated && relativeTime(pr.updated, now), pr.draft ? "Draft" : pr.state === "OPEN" ? "" : pr.state]
        .filter(Boolean)
        .join(" · "),
      {
        size: 12,
        color: "text-muted",
      },
    ),
    ...(ready ? [ui.text("Ready to merge", { size: 12, color: "status-success" })] : []),
    ui.text(pr.headSha.slice(0, 8), { mono: true, color: "text-muted", size: 11 }),
  ]
}
module.exports = { authorRow, commentRow, byline, avatar }
