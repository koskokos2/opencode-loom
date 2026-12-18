import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { build } from "vite"
import solid from "vite-plugin-solid"

const result = await build({
  configFile: false,
  plugins: [solid()],
  build: {
    target: "esnext",
    cssCodeSplit: false,
    write: false,
    rolldownOptions: {
      input: fileURLToPath(new URL("./embed-page.ts", import.meta.url)),
      output: { codeSplitting: false, format: "iife" },
    },
  },
})
const code = result.output.find((o) => o.type === "chunk").code
const css = result.output.find((o) => o.fileName.endsWith(".css")).source
const script = `const style=document.createElement("style");style.textContent=${JSON.stringify(css)};document.head.append(style);\n${code}`
writeFileSync(process.argv[2], "module.exports=" + JSON.stringify(script))
