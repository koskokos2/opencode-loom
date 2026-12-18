import { writeFile } from "node:fs/promises"
import { sidebarText } from "../src/gui/text/sidebar"

const entries = Object.entries(sidebarText).filter(([key]) =>
  /^(activity\.|git\.title\.|fix\.|git\.maintenancePrompt$|maintenance\.)/.test(key),
)
await writeFile(
  "gui/generated/git-text.js",
  `// Generated from sidebarText by build:rune.\nmodule.exports = ${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`,
)
