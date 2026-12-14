// Starts the stand-in window: reads the fixture, runs the plugin's GUI setup with the stand-in context, and renders the
// shell. `?session=<id>` opens the window on that session, as if its tab were already open.
import { createRoot } from "solid-js"
import { render } from "solid-js/web"
import definition from "../../../src/gui"
import type { Fixture } from "../server/fixture"
import { createHost } from "./context"
import { createServer } from "./opencode"
import { rpcInFlight } from "./rpc"
import { Shell } from "./shell"
import "./host.css"

const fixture = (await (await fetch("/__loom/fixture")).json()) as Fixture
// The window and the plugin live as long as the page.
const server = createServer(fixture)
const host = createRoot(() => {
  const created = createHost(definition, server, fixture)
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
    emit: server.emit,
    moves: server.moves,
    setActive: server.setActive,
    t: host.ctx.t,
    plural: host.ctx.plural,
    outside: host.outside,
    openTabs: host.openTabs,
    openSession: host.openSession,
    rpcInFlight,
  },
})
document.body.dataset.hostReady = ""
