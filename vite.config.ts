import { defineConfig, type BuildEnvironmentOptions } from "vite"
import { gui } from "@opencode/solid-reference/gui/vite"

// This build preserves the Solid comparison fixture. Nothing is lowered for older browsers: lowering
// rewrites `light-dark()` into a polyfill that only works alongside a `color-scheme` declaration, which this CSS lacks.
// The app evaluates the CommonJS bundle as a non-strict script, and Rolldown, unlike Rollup, adds no "use strict" for
// ES module input, so it is forced to keep the strict semantics the source is written and tested in.
export const guiBuild = {
  target: "esnext",
  rolldownOptions: { output: { strict: true } },
} satisfies BuildEnvironmentOptions

export default defineConfig({ plugins: [gui()], build: guiBuild })
