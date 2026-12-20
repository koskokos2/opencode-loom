const ui = require("@opencode/ui")
const { relativeTime } = require("./generated/agent-activity")

// Match src/pr-panel/avatar.tsx's initials and hsl(hue 40% 46%). Virtual
// rows draw these locally, including when the avatar URL is missing.
/** @param {string} login */
function avatar(login) {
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
  return ui.box({ w: 20, h: 20, radius: 10, center: true, fill: `#${channel(0)}${channel(8)}${channel(4)}` }, [
    ui.text(initials, { size: 9.5, weight: "semibold", color: "#ffffff" }),
  ])
}

/** @param {WindowContext} ctx @param {{author:string,created:number,isBot:boolean,role?:string,pending?:boolean}} c
 * @param {boolean} fresh @param {UiNode[]} [tools] */
function authorRow(ctx, c, fresh, tools = []) {
  return ui.row({ w: "full", gap: 8, align: "center" }, [
    avatar(c.author),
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
    ui.text(c.created ? relativeTime(c.created, ctx.services.System.Now()) : "", {
      size: 11.5,
      color: "text-weak",
      grow: 1,
      minW: 0,
      truncate: true,
    }),
    ...tools,
  ])
}

/** @param {UiNode} header @param {UiNode[]} body */
function commentRow(header, body) {
  return ui.col({ w: "full", px: 6, py: 4, gap: 4 }, [
    ui.box({ pin: { top: 0, left: 34, right: 6 }, h: 1, fill: "border-weak" }, []),
    header,
    ui.col({ w: "full", pl: 28, gap: 4 }, body),
  ])
}
module.exports = { authorRow, commentRow }
