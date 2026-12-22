const { createChannel } = require("./generated/channel")

/** @typedef {{sessionId:string,directory:string,tab:string}} Binding */
/** @typedef {{ready:(binding:Binding)=>void,receive:(binding:Binding,message:unknown)=>void,failed?:(error:string)=>void,unbound?:()=>void,theme?:()=>import("../src/changes-panel/page-state").PageTheme}} Handlers */

// These still count when they arrive just after another tab covered this one. Without them the page would wait for
// a reply, or show commits the host doesn't know it moved to. Anything that acts on the desktop is dropped.
const LASTING = new Set(["read", "cancel", "prShown", "settings"])
/** @param {unknown} body */
const lasting = (body) =>
  !!body && typeof body === "object" && "kind" in body && typeof body.kind === "string" && LASTING.has(body.kind)

// The browser belongs to this window. Changing the session or tab replaces
// its transport, while moving the same tab to full width only moves ui.embed.
/** @param {WindowContext} ctx @param {()=>string} bundle @param {Handlers} handlers */
function createChangesEmbed(ctx, bundle, handlers) {
  const { Embeds, System, Sessions, Layout } = ctx.services
  const changed = ctx.CreateSignal()
  /** @type {Binding|undefined} */
  let current
  /** @type {ReturnType<typeof createChannel>|undefined} */
  let channel
  let id = ""
  let scope = 0
  let generation = 0
  let starting = false
  let installed = false
  let disposed = false
  let paused = false
  let error = ""
  /** @type {TaskHandle|undefined} */
  let handshake
  /** @type {TaskHandle|undefined} */
  let monitor
  function routed() {
    const session = Sessions.Routed()
    return (
      !!current &&
      session?.serverId === "local" &&
      session.id === current.sessionId &&
      session.directory === current.directory
    )
  }
  function active() {
    return !!current && routed() && Layout.PanelState(current.tab, current.sessionId) === "visible"
  }
  function retained() {
    return !!current && routed() && Layout.PanelState(current.tab, current.sessionId) !== "closed"
  }
  // Desktop stops draining replies for an unmounted page. Neither end
  // should exhaust the retry budget while another tab owns the pane.
  /** @param {number} ms @param {()=>void} callback */
  function delay(ms, callback) {
    const token = scope
    function resume() {
      if (token !== scope) return
      if (!retained()) return unbind()
      if (active()) callback()
      else handle = task.delay(ms / 1000, resume)
    }
    let handle = task.delay(ms / 1000, resume)
    return () => handle.cancel()
  }
  function visibility() {
    const visible = active()
    if (!channel || paused !== visible || !safe()) return
    if (Embeds.PostMessage(id, { v: 1, kind: "visibility", scope, visible })) paused = !visible
  }
  function unbind() {
    // Release the old Solid root and its Git poll even when no other
    // Changes tab is opened. This control contains no workspace data.
    if (!disposed && !error && id && channel) Embeds.PostMessage(id, { v: 1, kind: "unbind", scope })
    scope++
    handshake?.cancel()
    monitor?.cancel()
    channel?.close()
    channel = undefined
    paused = false
    current = undefined
    handlers.unbound?.()
    if (!disposed) changed.Fire()
  }
  function close() {
    unbind()
    generation++
    starting = installed = false
    const previous = id
    id = ""
    if (previous) Embeds.Close(previous)
  }
  /** @param {string} message */
  function fail(message) {
    if (disposed || error) return
    error = message
    close()
    changed.Fire()
    handlers.failed?.(message)
  }
  // Never continue on an unexpected page, even if its scripts send a
  // plausible handshake. The local renderer needs no network or links.
  function safe() {
    if (!id) return false
    const state = Embeds.State(id)
    if (state.url === "about:blank" && state.status === "ready" && !state.loading) return true
    fail("The Changes renderer closed or navigated away.")
    return false
  }
  Embeds.Changed.Connect((key) => {
    if (key === id && installed) safe()
  })
  // A fast reload of about:blank can start and finish between two host
  // snapshots. Check the document itself while the panel is visible.
  function watch() {
    const token = scope
    monitor = task.delay(5, async () => {
      if (token !== scope || !current) return
      if (!retained()) return unbind()
      visibility()
      if (token !== scope) return
      if (!active()) return watch()
      if (!safe()) return
      const lost = () => {
        if (scope === token) fail("The Changes renderer stopped responding.")
      }
      monitor = task.delay(8, lost)
      try {
        /** @type {unknown} */
        const alive = await Embeds.EvalAsync(id, "window.__loomChangesReady === true")
        if (token !== scope) return
        monitor.cancel()
        if (alive !== true) return lost()
        watch()
      } catch {
        lost()
      }
    })
  }
  Embeds.Message.Connect((key, /** @type {unknown} */ message) => {
    if (key !== id || !installed || !current) return
    // Leaving the tab can overlap the final acknowledgement of a message.
    // Keep this page and its sequence numbers while it stays in the strip.
    if (!retained()) return unbind()
    if (!safe()) return
    if (channel) {
      const peer = channel
      visibility()
      if (
        message &&
        typeof message === "object" &&
        "v" in message &&
        message.v === 1 &&
        "scope" in message &&
        message.scope === scope &&
        "kind" in message &&
        message.kind === "offline"
      )
        return fail("The Changes renderer closed or reloaded.")
      return peer.receive(message)
    }
    if (
      !message ||
      typeof message !== "object" ||
      !("kind" in message) ||
      message.kind !== "ready" ||
      !("scope" in message) ||
      message.scope !== scope ||
      !("v" in message) ||
      message.v !== 1
    )
      return
    handshake?.cancel()
    const binding = current
    channel = createChannel(scope, {
      delay,
      post: (packet) => {
        if (!retained()) {
          unbind()
          return false
        }
        return safe() && Embeds.PostMessage(id, packet)
      },
      receive: (body) => {
        if (active() || lasting(body)) handlers.receive(binding, body)
      },
      fail,
    })
    changed.Fire()
    watch()
    handlers.ready(binding)
  })
  function connect(startingPage = false) {
    const token = scope
    let attempts = 0
    function hello() {
      if (token !== scope || channel || !current || !safe()) return
      if (!active()) return unbind()
      if (++attempts > 30) return fail("The Changes renderer did not answer.")
      Embeds.PostMessage(id, {
        v: 1,
        kind: "bind",
        scope,
        sessionId: current.sessionId,
        tab: current.tab,
        directory: current.directory,
        theme: handlers.theme?.(),
      })
      // A newly launched engine can take several seconds to deliver its
      // first page messages. Back off without increasing the message count.
      handshake = task.delay(startingPage && attempts > 10 ? 0.5 : 0.15, hello)
    }
    hello()
  }
  /** @param {number} token */
  function obsolete(token) {
    return disposed || token !== generation
  }
  async function start() {
    if (!Embeds.Available()) return fail("Desktop’s browser engine is unavailable.")
    starting = true
    const token = ++generation
    const until = System.Now() + 45000
    try {
      const created = await Embeds.CreateAsync({
        url: "about:blank",
        title: "Git changes",
        backgroundColor: "bg-base",
      })
      if (obsolete(token)) return Embeds.Close(created)
      id = created
      changed.Fire()
      let source
      while (!obsolete(token) && System.Now() < until) {
        const state = Embeds.State(id)
        if (state.status === "loading" || state.loading) {
          await task.wait(0.1)
          continue
        }
        if (!safe()) return
        try {
          source ??= bundle()
          /** @type {unknown} */
          const result = await Embeds.EvalAsync(
            id,
            `(()=>{
            if(location.href!=="about:blank" || window.top!==window)return false;
            const policy=document.createElement("meta");
            policy.httpEquiv="Content-Security-Policy";
            policy.content="default-src 'none'; script-src 'wasm-unsafe-eval'; img-src data: blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
            document.head.append(policy);
            document.addEventListener("click",e=>{if(e.target.closest?.("a"))e.preventDefault()},true);
            ${source}
            window.__loomChangesReady = true;
            return true
          })()`,
          )
          if (obsolete(token)) return
          if (result !== true) return fail("Could not load Git changes.")
        } catch (e) {
          if (obsolete(token)) return
          // Desktop can report a ready tab while still downloading Chromium.
          if (!String(e).includes("not running yet")) throw e
          await task.wait(0.3)
          continue
        }
        installed = true
        starting = false
        if (current) connect(true)
        return
      }
      if (!obsolete(token)) fail("Desktop’s browser engine is still starting. Try again shortly.")
    } catch {
      if (!obsolete(token)) fail("Could not start the Changes renderer.")
    }
  }
  /** @param {Binding} binding */
  function bind(binding) {
    if (disposed) return
    if (
      current?.sessionId === binding.sessionId &&
      current.tab === binding.tab &&
      current.directory === binding.directory
    )
      return visibility()
    unbind()
    // Replies compare the binding by identity, even if a tab is reopened
    // with exactly the same session, directory and tab key.
    current = { ...binding }
    error = ""
    if (!active()) return unbind()
    changed.Fire()
    if (installed) connect()
    else if (!starting) void start()
  }
  Sessions.RoutedChanged.Connect(() => {
    if (current && !retained()) unbind()
  })
  ctx.Disposing.Connect(() => {
    disposed = true
    close()
  })
  /** @param {Binding} binding @param {unknown} value */
  function send(binding, value) {
    return binding === current && retained() && !!channel?.send(value)
  }
  /** @param {Binding} binding */
  function render(binding) {
    const ui = require("@opencode/ui")
    changed.Version()
    if (error)
      return ui.col({ w: "full", align: "center", px: 20, py: 36, gap: 10 }, [
        ui.text(error, { size: 13, wrap: true }),
        ui.button({ key: "loom-retry-embed", text: "Retry", onPress: () => bind(binding) }),
      ])
    const ready =
      channel &&
      current?.sessionId === binding.sessionId &&
      current.tab === binding.tab &&
      current.directory === binding.directory
    // Desktop only drains page messages from a mounted embed. Hide the
    // previous session until the page acknowledges this binding.
    if (!ready)
      return ui.col({ w: "full", h: "full", clip: true }, [
        ui.row({ key: "loom-changes-start", w: "full", justify: "center", px: 20, pt: 36 }, [
          ui.text("Starting Git changes…", { key: "loom-changes-status", size: 13, color: "text-muted", wrap: true }),
        ]),
        ...(id && current?.sessionId === binding.sessionId && current.tab === binding.tab
          ? [ui.embed({ key: "loom-changes-embed", embed: id, w: "full", h: 1, opacity: 0 })]
          : []),
      ])
    return ui.embed({ key: "loom-changes-embed", embed: id, w: "full", h: "full" })
  }
  return { bind, unbind, render, send, fail }
}
module.exports = { createChangesEmbed }
