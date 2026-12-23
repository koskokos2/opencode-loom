const { eventDirectory } = require("./server-events")

// Reports the folders whose Git counts an event can have moved.
/** @param {WindowContext} ctx
 * @param {{schedule:()=>void,touch:(directory:string)=>void,touchAll:()=>void,fetched:()=>void}} deps */
function gitEvents(ctx, { schedule, touch, touchAll, fetched }) {
  const { Server, Sessions } = ctx.services
  for (const event of ["session.idle", "file.edited", "vcs.branch.updated"]) {
    Server.OnEvent(event, { server: "local" }).Connect((e) => {
      const directory = eventDirectory(e)
      if (directory) touch(directory)
      schedule()
    })
  }
  // The end of a run catches anything a step didn't report.
  for (const event of ["session.step.ended", "session.shell.ended"]) {
    Server.OnEvent(event, { server: "local" }).Connect((e) => {
      /** @type {unknown} */
      const payload = e.data
      if (!payload || typeof payload !== "object") return
      // A step that reports its touched files and touched none can't have moved the counts.
      if ("files" in payload && Array.isArray(payload.files) && !payload.files.length) return
      const id = "sessionID" in payload && typeof payload.sessionID === "string" ? payload.sessionID : ""
      const directory = eventDirectory(e) || Sessions.Get(id, "local")?.directory
      if (!directory) return
      touch(directory)
      schedule()
    })
  }
  // A Git notification can concern an inactive checkout. Coalesce affected
  // directories without listing projects and worktrees on every stage or fetch.
  for (const event of ["changed", "fetched"]) {
    Server.OnEvent("rpc.opencode-worktree-sidebar." + event, { server: "local" }).Connect((e) => {
      if (event === "fetched") fetched()
      /** @type {unknown} */
      const payload = e.data
      if (payload && typeof payload === "object" && "directory" in payload && typeof payload.directory === "string")
        touch(payload.directory)
      else if (
        payload &&
        typeof payload === "object" &&
        "directories" in payload &&
        Array.isArray(payload.directories)
      ) {
        for (const path of payload.directories) if (typeof path === "string") touch(path)
      } else touchAll()
      schedule()
    })
  }
}
module.exports = { gitEvents }
