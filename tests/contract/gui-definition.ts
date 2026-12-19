// Builds the GUI bundle as ES modules with the plugin's own Vite setup, loads it in a stand-in DOM and prints, as JSON,
// what the app and users depend on: the stores (persisted settings and state), the English strings, the icon names and
// the CSS the GUI adds, in the order the bundle evaluates it. Run in its own process (see gui-contract.test.ts) because
// the stand-in DOM would leak into other tests.
// Usage: bun --conditions=browser tests/contract/gui-definition.ts <output directory>
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { gui } from "@opencode/solid-reference/gui/vite"
import { Schema } from "effect"
import { join, resolve } from "node:path"
import { build, type Plugin } from "vite"
import { guiBuild } from "../../vite.config"

const outDir = resolve(process.argv[2] ?? join(import.meta.dir, "../.cache/gui-contract"))
const repoRoot = resolve(import.meta.dir, "../..")

const inlineCss: string[] = []
const captureCss: Plugin = {
  name: "capture-inline-css",
  generateBundle(_options, bundle) {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk") continue
      for (const id of chunk.moduleIds) {
        if (!id.endsWith(".css?inline")) continue
        const code = this.getModuleInfo(id)?.code ?? ""
        const literal = /export default\s+([\s\S]*?);?\s*$/.exec(code)?.[1]
        if (literal) inlineCss.push(new Function(`return ${literal}`)() as string)
      }
    }
  },
}

await build({
  configFile: false,
  root: repoRoot,
  logLevel: "error",
  // The shipped bundle's settings, so the CSS checked here is the CSS the app gets.
  build: guiBuild,
  plugins: [
    gui({ outFile: join(outDir, "gui.cjs") }),
    {
      name: "es-module-output",
      config: () => ({
        build: { outDir, lib: { entry: "src/gui.tsx", formats: ["es"], fileName: () => "gui.mjs" } },
      }),
    },
    captureCss,
  ],
})

GlobalRegistrator.register()
const definition = (await import(join(outDir, "gui.mjs"))).default as {
  icons: Record<string, unknown>
  stores: Record<string, { scope: string; schema: Schema.Top; initial: unknown }>
  i18n: Record<string, Record<string, string>>
}

const stores = Object.fromEntries(
  Object.entries(definition.stores).map(([name, store]) => [
    name,
    { scope: store.scope, initial: store.initial, schema: Schema.toJsonSchemaDocument(store.schema) },
  ]),
)
// Comments, whitespace and file boundaries don't matter to the cascade, so moving rules between files, or comments
// within them, keeps the same text as long as the rules stay in the same order. One rule per line keeps a diff of two
// runs' gui.css readable.
const css = inlineCss
  .join("\n")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\s+/g, " ")
  .replace(/\s*([{};,>])\s*/g, "$1")
  .replace(/}/g, "}\n")
  .trim()
await Bun.write(join(outDir, "gui.css"), css)
process.stdout.write(
  JSON.stringify({
    keys: Object.keys(definition).sort(),
    icons: Object.keys(definition.icons).sort(),
    stores,
    i18n: definition.i18n,
    css: {
      length: css.length,
      sha256: new Bun.CryptoHasher("sha256").update(css).digest("hex"),
    },
  }),
)
process.exit(0)
