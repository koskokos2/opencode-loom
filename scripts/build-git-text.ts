import { writeFile } from "node:fs/promises"
import { sidebarText } from "../src/gui/text/sidebar"
import { prPanelText } from "../src/gui/text/pr-panel"

const entries = Object.entries(sidebarText).filter(([key]) =>
  /^(activity\.|git\.title\.|fix\.|git\.maintenancePrompt$|maintenance\.)/.test(key),
)
await writeFile(
  "gui/generated/git-text.js",
  `// Generated from sidebarText by build:rune.\nmodule.exports = ${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`,
)
const reviewer = Object.entries(prPanelText).filter(
  ([key]) => key.startsWith("pr.reviewer.") || key.endsWith("Prompt") || key === "pr.forkPushNote",
)
await writeFile(
  "gui/generated/reviewer-text.js",
  `// Generated from prPanelText by build:rune.\nmodule.exports = ${JSON.stringify(Object.fromEntries(reviewer), null, 2)}\n`,
)
