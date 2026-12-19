// Serves the stand-in OpenCode window (host/) with the plugin's GUI, and runs the plugin's server part behind it.
// Usage: bunx vite --config tests/e2e/vite.config.ts
import "./server/env"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import solid from "vite-plugin-solid"
import { loomBridge } from "./server/bridge"

export default defineConfig({
  root: fileURLToPath(new URL("./host", import.meta.url)),
  resolve: { alias: { "@opencode/plugin/gui": "@opencode/solid-reference/gui" } },
  plugins: [solid(), loomBridge()],
  server: {
    port: Number(process.env.LOOM_E2E_PORT ?? 5310),
    strictPort: true,
    fs: { allow: [fileURLToPath(new URL("../..", import.meta.url))] },
    // A run tests the code as it was when the server started; edits mid-run must not reload pages under a test.
    hmr: false,
    watch: null,
  },
  clearScreen: false,
})
