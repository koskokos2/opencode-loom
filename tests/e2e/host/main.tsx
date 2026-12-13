// Starts the stand-in window: reads the fixture, runs the plugin's GUI setup with the stand-in context, and renders the
// shell. `?session=<id>` opens the window on that session, as if its tab were already open.
import { createRoot } from "solid-js"
import { render } from "solid-js/web"
import type { Plugin } from "@opencode/plugin/gui"
import definition from "../../../src/gui"
import type { Fixture } from "../server/fixture"
import { createHost } from "./context"
import { createServer } from "./opencode"
import { rpcInFlight } from "./rpc"
import { Shell } from "./shell"
import "./host.css"

const fixture = (await (await fetch("/__loom/fixture")).json()) as Fixture
// The window and the plugin live as long as the page.
const host = createRoot(() => {
  const created = createHost(definition as Plugin.Definition, createServer(fixture), fixture)
  const session = new URLSearchParams(location.search).get("session")
  if (session) created.openSession(session)
  definition.setup?.(created.ctx as never)
  return created
})
render(() => <Shell host={host} />, document.getElementById("root")!)

// For tests: the plugin's own copy (so assertions follow its wording), what it asked of the world outside the window,
// and whether RPC calls are still running.
Object.assign(window, {
  loomHost: {
    t: host.ctx.t,
    plural: host.ctx.plural,
    outside: host.outside,
    rpcInFlight,
  },
})
document.body.dataset.hostReady = ""
