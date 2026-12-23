const ui = require("@opencode/ui")
const { prMark } = require("./pr-mark")
const { factRows } = require("./pr-dashboard-model")
const { hoverMark } = require("./hover-mark")

const STATES = { open: "Open", draft: "Draft", merged: "Merged" }
const TONES = /** @type {const} */ ({
  good: ["✓", "status-success"],
  bad: ["✕", "status-danger"],
  new: ["•", "status-info"],
  neutral: ["•", "text-muted"],
})

/** The base a checkout is compared with, as the folder menu names it. @param {GitState|undefined} state */
function baseLabel(state) {
  if (!state?.base) return ""
  return state.branch === state.base ? `origin/${state.base}` : state.base
}

/** What a checked-out PR's hover card lists.
 * @param {BranchPr} pr @param {string} unread @param {GitState|undefined} state */
function cardFacts(pr, unread, state) {
  // The heading already names the state.
  const facts = factRows(pr, false, unread).filter((fact) => fact.label !== "Draft" && fact.label !== "Merged")
  if (pr.state !== "merged" && state?.baseBehind)
    facts.push({ label: `${state.baseBehind} behind ${baseLabel(state)} as of the last fetch`, tone: "neutral" })
  return facts
}

/** The icon of a checked-out branch's PR, with its hover card. `repo` names the repository where no folder row does.
 * @param {TreeData} data @param {ReturnType<typeof import("./pr-reader").installReader>} reader @param {BranchPr} pr
 * @param {{key:string,path:string,size:number,repo?:boolean,props?:Partial<UiFrameProps>}} options */
function branchPr(data, reader, pr, { key, path, size, repo, props }) {
  const unread = reader.comments.label(pr)
  const facts = cardFacts(pr, unread, data.git.get(path))
  const name = `${repo ? pr.repo.split("/").pop() + " " : ""}#${pr.number}`
  return ui.tooltip({ key: "card-" + key, side: "bottom", align: "start" }, [
    ui.frame(
      {
        key,
        role: "button",
        focusable: true,
        label: [`${pr.repo} #${pr.number}`, pr.title, STATES[pr.state], ...facts.map((fact) => fact.label)].join(" · "),
        direction: "row",
        align: "center",
        ...hoverMark.props,
        ...props,
        onPress: () => reader.open(pr),
        onContextMenu: (e) => void reader.markMenu(pr, e),
      },
      [...hoverMark.mark(), prMark(pr, unread, size, { folder: true, still: data.reducedMotion() })],
    ),
    ui.col({ maxW: 280, gap: 4, py: 2 }, [
      ui.text(`${name} · ${STATES[pr.state]}`, { size: 11, color: "text-muted" }),
      ui.text(pr.title, { size: 12, weight: "medium", wrap: true, maxW: 280 }),
      ...facts.map(({ label, tone }) => {
        const [glyph, color] = TONES[tone === "wait" ? "neutral" : tone]
        return ui.row({ gap: 6, align: "center" }, [
          ui.box({ w: 10, center: true }, [
            tone === "wait" ? ui.loader({ size: 9 }) : ui.text(glyph, { size: 11, color }),
          ]),
          ui.text(label, { size: 11.5 }),
        ])
      }),
    ]),
  ])
}
module.exports = { branchPr, baseLabel, cardFacts }
