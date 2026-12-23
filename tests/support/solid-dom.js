// Preload for DOM checks of Desktop 2.5 components: compiles their JSX as the app's build does and gives them a page.
// They run in a process of their own, because the page and Solid's browser build would leak into other tests.
import { transformAsync } from "@babel/core"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import solid from "babel-preset-solid"

GlobalRegistrator.register({ url: "http://localhost/" })
Bun.plugin({
  name: "solid-jsx",
  setup(build) {
    build.onLoad({ filter: /\.[jt]sx$/ }, async ({ path }) => {
      const result = await transformAsync(await Bun.file(path).text(), {
        filename: path,
        babelrc: false,
        configFile: false,
        parserOpts: { plugins: ["typescript", "jsx"] },
        presets: [solid],
      })
      return { contents: result.code, loader: "ts" }
    })
  },
})
