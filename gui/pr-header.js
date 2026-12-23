const ui = require("@opencode/ui")
const { stateIcon } = require("./pr-mark")
const { copyControl, copied } = require("./pr-copy")
const { byline, inlineStatus } = require("./pr-author")
const { reviewerItems } = require("./pr-reviewers")
const { plural, t } = require("./pr-parts")
const { busyButtons } = require("./busy-buttons")

/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {ReturnType<typeof busyButtons>} Buttons */

/**
 * @param {WindowContext} ctx @param {Detail} pr @param {string} prefix @param {{narrow:boolean,inline:boolean}} layout
 * @param {{loading:boolean,refresh?:()=>void,tools:UiNode[],buttons?:Buttons}} options Without `refresh` its button is disabled.
 */
function titleRow(ctx, pr, prefix, layout, options) {
  const { buttons = busyButtons() } = options
  const kind = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.draft ? "draft" : "open"
  const name = { merged: "Merged", closed: "Closed", draft: "Draft", open: "Open" }[kind]
  const words = pr.title.split(/\s+/).filter(Boolean)
  /** @param {string} text */
  const word = (text) =>
    ui.text(text, {
      size: layout.narrow ? 14 : 14.5,
      weight: "semibold",
      tracking: -0.15,
      lineHeight: 20,
      color: "text-strong",
      noWrap: true,
      truncate: true,
      minW: 0,
      shrink: true,
    })
  return ui.row({ w: "full", gap: 8, align: "start" }, [
    ui.box({ mt: 2, opacity: 0.9, help: name, label: name, shrink: false }, [stateIcon(kind, 16)]),
    // Above 1500 points the tools follow the title instead of the panel's edge.
    ui.row({ grow: layout.inline ? 0 : 1, shrink: true, minW: 0, gap: 4, align: "end", hoverGroup: true }, [
      // Each word is its own item in a wrapping row, and the last word carries the
      // copy button, so the button follows the title's last word as in 2.5.
      ui.frame(
        {
          key: prefix + "title",
          role: "button",
          direction: "row",
          wrap: true,
          align: "center",
          minW: 0,
          shrink: true,
          focusable: true,
          label: pr.title,
          help: t("pr.openOnGitHub"),
          onPress: () => ctx.services.System.OpenExternal(pr.url),
        },
        [
          // A wrapping row also puts its gap between lines, so spaces separate the words.
          ...words.slice(0, -1).map((w) => word(w + " ")),
          ui.row({ gap: 4, align: "center", minW: 0, shrink: true }, [
            ...words.slice(-1).map(word),
            copyControl(ctx, prefix + "copy-link", "link", pr.url, t("pr.copiedLink"), true),
          ]),
        ],
      ),
    ]),
    ui.row({ gap: 1, align: "center", mt: -2, mb: -2, shrink: false }, [
      ...(layout.narrow
        ? []
        : [
            ui.row({ key: prefix + "number", gap: 5, align: "center", mr: 3, help: `${pr.repo} #${pr.number}` }, [
              ui.text(pr.repo.split("/").pop() || pr.repo, {
                size: 11.5,
                color: "text-faint",
                maxW: 160,
                truncate: true,
              }),
              ui.text(`#${pr.number}`, {
                size: 11.5,
                color: "text-faint",
                mono: true,
                weight: "semibold",
                noWrap: true,
              }),
            ]),
          ]),
      ...options.tools,
      buttons.icon({
        key: prefix + "refresh",
        icon: "refresh",
        label: "Refresh",
        help: "Refresh",
        size: "small",
        variant: "ghost-muted",
        busy: options.loading,
        disabled: !options.refresh,
        onPress: options.refresh,
      }),
    ]),
  ])
}

// Rune can't measure text, so the header's layout choices estimate widths:
// 11-point text is about 6.3 points a character.
/** @param {Detail} pr */
const reviewersWidth = (pr) => pr.reviewers.reduce((sum, r) => sum + 22 + r.login.length * 6.4, 0)
/** @param {Detail} pr @param {number} actions */
const authorWidth = (pr, actions) =>
  (pr.author.length + 1 + 4 + 18 + (inlineStatus(pr)?.label.length ?? 0)) * 6.3 + actions * 100 + 40

// The branch line joins the author line when both fit on one line beside a
// branch name of up to 200 points.
/** @param {Detail} pr @param {number} width @param {number} actions */
function joins(pr, width, actions) {
  if (!width) return false
  const who = authorWidth(pr, actions) + (pr.reviewers.length ? 40 + reviewersWidth(pr) : 0)
  const branch = Math.min(200, (pr.branch.length + pr.base.length + 3) * 6.6) + 80
  return 16 + 24 + branch + 24 + who + 16 < width
}

/**
 * @param {WindowContext} ctx @param {Detail} pr @param {string} prefix
 * @param {{width:number,full:boolean,openDiff:()=>void,update:()=>void,updating:boolean,buttons?:Buttons,actions:UiNode[]}} options
 */
function metaRows(ctx, pr, prefix, options) {
  const behind = pr.behindBy ?? 0
  const quietlyBehind =
    pr.state === "OPEN" && behind > 0 && pr.mergeState !== "BEHIND" && pr.mergeable !== "CONFLICTING"
  const notRequired = ["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(pr.mergeState)
  const copy = copied(ctx)
  copy.changed.Version()
  const branchCopied = copy.key === prefix + "copy-branch"
  const narrow = !options.full && options.width > 0 && options.width <= 420
  const stacked = !options.full && options.width > 0 && options.width <= 560
  const joined = !stacked && joins(pr, options.full ? 0 : options.width, options.actions.length)
  const branch = ui.row({ gap: 8, align: "center", minW: 0, shrink: true }, [
    ui.frame(
      {
        key: prefix + "copy-branch",
        role: "button",
        direction: "row",
        align: "center",
        focusable: true,
        shrink: true,
        minW: 0,
        label: t("pr.copyBranch"),
        help: branchCopied ? t("pr.copiedBranch") : t("pr.copyBranch"),
        hoverGroup: true,
        onPress: () => {
          ctx.services.System.CopyText(pr.branch)
          copy.timer?.cancel()
          copy.key = prefix + "copy-branch"
          copy.changed.Fire()
          copy.timer = task.delay(1.5, () => {
            copy.key = ""
            copy.changed.Fire()
          })
        },
      },
      [
        ui.text(`${pr.branch} → ${pr.base}`, {
          key: prefix + "branch",
          size: 11,
          mono: true,
          minW: 0,
          truncate: true,
          color: branchCopied ? "status-success" : "text-muted",
          hoverGroupColor: branchCopied ? undefined : "text-base",
        }),
      ],
    ),
    ui.frame(
      {
        key: prefix + "files",
        role: "button",
        direction: "row",
        align: "center",
        focusable: true,
        shrink: false,
        gap: 3,
        px: 5,
        py: 1,
        my: -1,
        mr: -5,
        radius: 4,
        label: t("pr.openDiff"),
        help: t("pr.openDiff"),
        hover: "surface-hover",
        onPress: options.openDiff,
      },
      [
        ui.text(`+${pr.additions}`, { color: "status-success", size: 11, tabular: true }),
        ui.text(`−${pr.deletions}`, { color: "status-danger", size: 11, tabular: true }),
      ],
    ),
    ...(quietlyBehind
      ? [
          ui.frame(
            {
              key: prefix + "behind",
              role: "button",
              direction: "row",
              align: "center",
              focusable: true,
              shrink: false,
              gap: 3,
              px: 5,
              py: 1,
              my: -1,
              radius: 4,
              label: t("pr.behindUpdate"),
              help: plural(notRequired ? "pr.behindNotRequired" : "pr.behindCount", behind, { base: pr.base }),
              hover: options.updating ? undefined : "surface-hover",
              hoverGroup: true,
              opacity: options.updating ? 0.5 : undefined,
              onPress: options.updating ? undefined : options.update,
            },
            [
              options.buttons?.spins(prefix + "behind", options.updating)
                ? ui.loader({ size: 12 })
                : ui.icon("refresh", { size: 12, color: "text-muted", hoverGroupColor: "text-base" }),
              ui.text(t("pr.behindUpdate"), { size: 11, color: "text-muted", hoverGroupColor: "text-base" }),
            ],
          ),
        ]
      : []),
  ])
  // Rune places a node once, so the action pills go either here or on their own line.
  const actions =
    !stacked && options.actions.length
      ? [ui.row({ ml: 3, gap: 6, align: "center", shrink: false }, options.actions)]
      : []
  const reviewers = reviewerItems(ctx, pr, prefix, !narrow)
  // Reviewers follow the author when they all fit; otherwise they take their own
  // line as one group, rather than splitting across the author line and the next.
  const room = options.width - 56
  const inline =
    joined ||
    narrow ||
    options.full ||
    !options.width ||
    authorWidth(pr, stacked ? 0 : options.actions.length) + 40 + reviewersWidth(pr) <= room
  const who = ui.row({ w: joined ? undefined : "full", gap: 8, align: "center", wrap: !joined, shrink: false }, [
    ...byline(ctx, pr, prefix),
    ...actions,
    ...(reviewers.length && inline ? [ui.box({ grow: 1, maxW: 40, ml: -8 }, []), ...reviewers] : []),
  ])
  const own =
    reviewers.length && !inline ? [ui.row({ w: "full", gap: 8, mt: 4, align: "center", wrap: true }, reviewers)] : []
  if (joined)
    return ui.row({ w: "full", pl: 24, align: "center" }, [
      branch,
      ui.row({ ml: 12, pl: 12, align: "center", shrink: false }, [
        ui.box({ pin: { left: 0, top: 0, bottom: 0 }, w: 1, fill: "border-base" }, []),
        who,
      ]),
    ])
  return ui.col({ w: "full", pl: 24, gap: 8 }, [
    branch,
    who,
    ...own,
    ...(stacked && options.actions.length ? [ui.row({ w: "full", gap: 6, align: "center" }, options.actions)] : []),
  ])
}

module.exports = { titleRow, metaRows }
