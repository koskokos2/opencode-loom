// Injected only into a temporary copy with a synthetic session and files.
module.exports = function probe(ctx, panels) {
  const { Layout, System, Server, Sessions } = ctx.services
  const began = System.Now()
  let payload
  let owner
  let firstWidth
  let created = 0
  let reads
  let input = false
  let reload = false
  let interruptions = 0
  let cycles = 0
  let readyAt = 0
  let echoedAt = 0
  const initial = () => ({
    kind: "render",
    initial: {
      ...require("./changes-state").changesState(ctx).initial(owner),
      theme: require("./changes").appearance(ctx.services.Theme),
      platform: ctx.services.App.Platform,
    },
  })
  const identify = (props) => ({ sessionId: props.sessionId, tab: "changes", directory: props.directory })
  function log(message) {
    if (!owner) return
    void Server.RequestAsync(
      "PATCH",
      "/api/session/" + owner.sessionId,
      { title: `${message} · ${System.Now() - began} ms` },
      { server: "local" },
    )
  }
  const embed = require("./changes-embed").createChangesEmbed(
    ctx,
    () => {
      created++
      return require("./generated/changes-page")
    },
    {
      failed: (message) => {
        reads?.close()
        if (reload) interruptions++
        log(message)
      },
      ready: async (binding) => {
        readyAt = System.Now() - began
        log("Renderer ready")
        try {
          const rpc = require("./rpc").loomRpc(Server)
          reads?.close()
          reads = require("./changes-reads").changesReads(rpc, binding, (message) => embed.send(binding, message))
          if (input || reload) return embed.send(binding, initial())
          const directory = binding.directory
          const result = await rpc("gitChanges", { directory })
          const files = []
          for (const file of result.files) {
            const patch = await rpc("gitFileDiff", { directory, path: file.path, mode: "unstaged", untracked: true })
            files.push({ path: file.path, patch: patch.patch })
          }
          if (
            files.length !== 13 ||
            files.some((f) => !f.patch.includes("🌲")) ||
            files.reduce((n, f) => n + f.patch.length, 0) < 4200000
          )
            return log("Invalid test payload")
          payload = files
          if (!embed.send(binding, files)) log("Could not send changes")
        } catch (e) {
          log(String(e))
        }
      },
      receive(binding, message) {
        const { data, sequence, width, kind } = message
        if (kind === "read" || kind === "cancel") return void reads.receive(message)
        if (kind === "settings") return
        if (kind === "failure") return log(message.message)
        if (reload) {
          if (kind !== "rendered") return
          if (created !== interruptions + 1 || message.top !== 240) return log("Unexpected renderer state")
          if (created <= 3) {
            log("Reload")
            embed.send(binding, "reload")
          } else if (created === 4) log("Recovered after three reloads")
          return
        }
        if (input) {
          if (kind === "rendered") return log("Mounted")
          if (kind === "input")
            return log(
              message.wheel && message.keyboard && message.top > 240
                ? "Input verified"
                : `Input ${message.wheel} ${message.keyboard} ${message.top}`,
            )
          return
        }
        if (sequence === 1) {
          if (
            !Array.isArray(data) ||
            data.length !== payload.length ||
            data.some((f, i) => f.path !== payload[i].path || f.patch !== payload[i].patch)
          )
            return log("Payload mismatch")
          payload = undefined
          echoedAt = System.Now() - began
          log("Mounting Changes")
          embed.send(binding, initial())
        } else if (kind === "rendered" && sequence === 2 && message.top === 240) {
          firstWidth = width
          log("Rendered")
          panels.toggle()
          task.delay(0.8, () => embed.send(binding, "expanded"))
        } else if (sequence === 3 + cycles * 3 && data === "expanded" && width > firstWidth && message.top > 0) {
          panels.toggle()
          task.delay(0.8, () => embed.send(binding, "collapsed"))
        } else if (
          sequence === 4 + cycles * 3 &&
          data === "collapsed" &&
          width === firstWidth &&
          message.top === 240 &&
          created === 1
        ) {
          Layout.OpenPanel("prs")
          const pause = cycles === 2 ? 12 : 0.4
          task.delay(pause, () => Layout.OpenPanel("changes"))
          task.delay(pause + 0.6, () => embed.send(binding, "returned"))
        } else if (
          sequence === 5 + cycles * 3 &&
          data === "returned" &&
          width === firstWidth &&
          message.top === 240 &&
          created === 1
        ) {
          if (++cycles === require("./probe-cycles"))
            return log(`Verified · ready ${readyAt} ms · echoed ${echoedAt} ms · ${cycles} cycles`)
          panels.toggle()
          task.delay(0.6, () => embed.send(binding, "expanded"))
        } else log(`Unexpected ${sequence}, ${width}, ${firstWidth}, ${created}, ${message.top}`)
      },
    },
  )
  panels.register(
    {
      id: "changes",
      title: "Changes",
      focus: (props) => {
        if (!owner || props.sessionId !== owner.sessionId) return
        embed.bind(owner)
      },
      render: (props) => embed.render(identify(props)),
    },
    "Changes transport check",
  )
  task.delay(1, () => {
    const session = Sessions.Routed()
    input = session?.title === "Check Changes input"
    reload = session?.title === "Check Changes reload"
    if (
      !session ||
      (!input && !reload && session.title !== "Check Changes transport") ||
      session.directory !== require("./probe-directory")
    )
      return
    owner = identify({ sessionId: session.id, directory: session.directory })
    log("Opening")
    Layout.OpenPanel("changes")
  })
}
