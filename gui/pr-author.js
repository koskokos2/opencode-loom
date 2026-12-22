const ui = require("@opencode/ui")
const { relative } = require("./generated/reader-text")
const { pill, rule, t } = require("./pr-parts")
const { githubLink } = require("./pr-markdown")

// Match src/pr-panel/avatar.tsx's initials and hsl(hue 40% 46%) when an
// avatar is missing, untrusted or unavailable.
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
      ui.text(initials, { size: size >= 32 ? 12 : size * 0.475, weight: "semibold", color: "#ffffff" }),
    ])
  if (!url || !/^https:\/\/avatars\.githubusercontent\.com\/[\w./?=&%-]+$/i.test(url)) return fallback()
  return ui.image({ src: url, w: size, h: size, radius: size / 2, fit: "cover", label: "Avatar: " + login }, [
    fallback(),
  ])
}

/** @param {string} text @param {boolean} [bot] */
function tag(text, bot = false) {
  return ui.box(
    {
      px: 5,
      h: 18,
      center: true,
      radius: 4,
      border: bot ? "#a371f757" : "border-base",
      fill: bot ? "#a371f71f" : undefined,
    },
    [ui.text(text, { size: 10, color: bot ? "#b88cff" : "text-muted", noWrap: true })],
  )
}

/** @typedef {{id:string,url:string,author:string,avatarUrl?:string,created:number,isBot:boolean,role?:string,pending?:boolean}} Commenter */
/** @typedef {{author?:boolean,fresh?:boolean,opened?:()=>void,tags?:UiNode[],tools?:UiNode[],preview?:string,avatarSize?:number}} AuthorOptions */
// Avatar, name and role tags, the age linking to GitHub, then state tags, a
// folded comment's first line and the comment's own tools at the end.
/** @param {WindowContext} ctx @param {Commenter} c @param {AuthorOptions} [options] */
function authorRow(ctx, c, options = {}) {
  const age = c.created ? relative(c.created, ctx.services.System.Now()) : ""
  return ui.row({ w: "full", gap: 8, align: "center", minH: 20 }, [
    avatar(c.author, c.avatarUrl),
    ui.row({ grow: 1, minW: 0, gap: 6, align: "center" }, [
      ui.text(c.author, {
        size: 12,
        weight: "semibold",
        truncate: true,
        minW: 0,
        shrink: true,
        color: options.preview ? "text-weak" : "text-base",
        help: c.author,
      }),
      ...(options.author ? [tag("Author")] : []),
      ...(c.pending ? [tag("Pending")] : []),
      ...(c.isBot ? [tag("Bot", true)] : []),
      ...(c.role ? [tag(c.role)] : []),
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
                shrink: false,
                h: 20,
                justify: "center",
                onPress: () => {
                  options.opened?.()
                  ctx.services.System.OpenExternal(c.url)
                },
              },
              [ui.text(`${age} ↗`, { size: 11.5, color: "text-muted", hoverGroupColor: "text-base", noWrap: true })],
            ),
          ]
        : [ui.text(age, { size: 11.5, color: "text-muted", noWrap: true })]),
      ...(options.fresh ? [pill("New", "new")] : []),
      ...(options.tags || []),
      options.preview
        ? ui.text(options.preview, { size: 12, color: "text-weak", grow: 1, minW: 0, truncate: true })
        : ui.box({ grow: 1 }, []),
    ]),
    ...(options.tools?.length ? [ui.row({ gap: 2, align: "center", my: -4 }, options.tools)] : []),
  ])
}

/** @typedef {{pl:number,pr:number,pt:number,pb:number,inset:number,divider?:{left:number,right:number},accent?:Color,opacity?:number}} RowLayout */
// One comment: a header, then the body indented to start under the name. A
// rule between comments starts at the name, so the avatars read as a column.
/** @param {UiNode} header @param {UiNode[]} body @param {RowLayout} layout */
function commentRow(header, body, layout) {
  return ui.col(
    { w: "full", pl: layout.pl, pr: layout.pr, pt: layout.pt, pb: layout.pb, gap: 4, opacity: layout.opacity },
    [
      ...(layout.accent ? [ui.box({ pin: { left: 0, top: 0, bottom: 0 }, w: 2, fill: layout.accent }, [])] : []),
      ...(layout.divider ? [rule("top", "#8080801a", layout.divider)] : []),
      header,
      ...(body.length ? [ui.col({ w: "full", pl: layout.inset, gap: 4 }, body)] : []),
    ],
  )
}

/** @param {import("./pr-history").Detail} pr @returns {{tone:"ok"|"danger"|"warn"|"muted",label:string}|undefined} */
function inlineStatus(pr) {
  if (pr.state !== "OPEN") return
  if (pr.review === "CHANGES_REQUESTED") return { tone: "danger", label: "Changes requested" }
  if (pr.mergeState === "CLEAN" && pr.mergeable !== "CONFLICTING" && !pr.draft)
    return { tone: "ok", label: "Ready to merge" }
  if (pr.review === "APPROVED") return { tone: "ok", label: "Approved" }
  if (pr.mergeState === "BEHIND") return { tone: "warn", label: "Behind base" }
  if (pr.review === "REVIEW_REQUIRED") return { tone: "muted", label: "Review required" }
}

const separator = () => ui.text("·", { size: 11.5, color: "text-muted", opacity: 0.35, mx: -3 })

/** @param {WindowContext} ctx @param {import("./pr-history").Detail} pr @param {string} prefix */
function byline(ctx, pr, prefix) {
  const now = ctx.services.System.Now()
  const profile = pr.authorProfile ?? {}
  const url = profile.url
  const label = "@" + pr.author
  const age = relative(pr.created, now)
  const opened = !age ? "" : age === "now" ? t("pr.author.openedJustNow") : t("pr.author.opened", { age })
  const link = !!url && githubLink(url)
  const name = ui.text(label, { size: 11.5, weight: "medium", color: "text-base", truncate: true, minW: 0 })
  const card = ui.col({ minW: 160, maxW: 260, gap: 6 }, [
    ui.row({ gap: 8, align: "center" }, [
      avatar(pr.author, profile.avatarUrl, 32),
      ui.col({ minW: 0, shrink: true }, [
        ui.text(profile.name || pr.author, { size: 13, weight: "semibold", wrap: true }),
        ...(profile.name ? [ui.text(label, { size: 11, mono: true, opacity: 0.65 })] : []),
      ]),
    ]),
    ...(opened ? [ui.text(opened, { size: 12, wrap: true })] : []),
    ...(link ? [ui.text(t("pr.reviewer.open"), { size: 11, opacity: 0.6 })] : []),
  ])
  const status = inlineStatus(pr)
  return [
    ui.tooltip({ key: prefix + "author-card", side: "bottom", align: "start" }, [
      link
        ? ui.row(
            {
              key: prefix + "author",
              role: "button",
              label: [profile.name || pr.author, opened].filter(Boolean).join(", "),
              focusable: true,
              minW: 0,
              onPress: () => ctx.services.System.OpenExternal(url),
            },
            [name],
          )
        : name,
      card,
    ]),
    separator(),
    ui.text(relative(pr.updated, now), { size: 11.5, color: "text-muted", noWrap: true }),
    ...(status
      ? [
          separator(),
          ui.text(status.label, {
            key: prefix + "status",
            size: 11.5,
            weight: "medium",
            noWrap: true,
            color:
              status.tone === "ok"
                ? "status-success"
                : status.tone === "danger"
                  ? "status-danger"
                  : status.tone === "warn"
                    ? "status-warning"
                    : "text-muted",
          }),
        ]
      : []),
  ]
}
module.exports = { authorRow, commentRow, byline, avatar, inlineStatus, separator, tag }
