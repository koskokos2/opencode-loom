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
  let readyAt = 0
  let echoedAt = 0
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
      return require("./probe-page")
    },
    {
      failed: log,
      ready: async (binding) => {
        readyAt = System.Now() - began
        log("Renderer ready")
        try {
          const rpc = require("./rpc").loomRpc(Server)
          reads?.close()
          reads = require("./changes-reads").changesReads(rpc, binding, (message) => embed.send(binding, message))
          if (input) return embed.send(binding, "render")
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
        if (kind === "failure") return log(message.message)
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
          embed.send(binding, "render")
        } else if (kind === "rendered" && sequence === 2 && message.top === 240) {
          firstWidth = width
          log("Rendered")
          panels.toggle()
          task.delay(0.8, () => embed.send(binding, "expanded"))
        } else if (sequence === 3 && data === "expanded" && width > firstWidth && message.top > 0) {
          panels.toggle()
          task.delay(0.8, () => embed.send(binding, "collapsed"))
        } else if (
          sequence === 4 &&
          data === "collapsed" &&
          width === firstWidth &&
          message.top === 240 &&
          created === 1
        ) {
          log(`Verified · ready ${readyAt} ms · echoed ${echoedAt} ms`)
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
    if (
      !session ||
      (!input && session.title !== "Check Changes transport") ||
      session.directory !== require("./probe-directory")
    )
      return
    owner = identify({ sessionId: session.id, directory: session.directory })
    log("Opening")
    Layout.OpenPanel("changes")
  })
}
