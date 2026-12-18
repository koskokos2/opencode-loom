import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { build } from "vite"
import solid from "vite-plugin-solid"

const probe = process.argv[2]
const result = await build({
  configFile: false,
  plugins: [solid()],
  build: {
    target: "esnext",
    cssCodeSplit: false,
    write: false,
    rolldownOptions: {
      input: fileURLToPath(
        new URL(probe ? "../tests/desktop/embed-page.ts" : "../src/changes-panel/page.ts", import.meta.url),
      ),
      output: { codeSplitting: false, format: "iife" },
    },
  },
})
const code = result.output.find((o) => o.type === "chunk").code
const css = result.output.find((o) => o.fileName.endsWith(".css")).source
const script = `const style=document.createElement("style");style.textContent=${JSON.stringify(css)};document.head.append(style);\n${code}`
writeFileSync(
  probe || new URL("../gui/generated/changes-page.js", import.meta.url),
  "module.exports=" + JSON.stringify(script) + "\n",
)
