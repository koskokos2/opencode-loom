const { panelRoute } = require("./panel-history")
/** @param {unknown} value @returns {value is Record<string,unknown>} */
function object(value) {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** @param {string} path */
function relative(path) {
  return !/^(?:[\\/]|[a-z]:)/i.test(path) && !path.includes("\0") && !path.split(/[\\/]/).includes("..")
}

// Resolve file metadata and write scope from this binding's most recent Git list.
/** @param {Rpc} rpc @param {import("./changes-embed").Binding} binding @param {(message:unknown)=>boolean} send
 * @param {{source?:import("./changes-source").Source, turn?:()=>ReturnType<typeof import("./changes-turn").lastTurn>,
 * review?:ReturnType<typeof import("./changes-review").diffReview>,write?:ReturnType<typeof import("./changes-write").workingWrites>,
 * base?:(branch?:string)=>{base?:string,baseSha?:string}|undefined}} [options] */
function changesReads(rpc, binding, send, { source, turn, review, write, base } = {}) {
  const { sessionId } = binding
  const folder = () => source?.directory ?? binding.directory
  const route = panelRoute(binding.tab)
  /** @type {Map<string,import("../src/rpc/git-types").ChangedFile>} */
  let files = new Map()
  /** @type {Map<string, typeof files>} */
  const ranges = new Map()
  /** @type {Map<string, Promise<RpcResults["gitRangeFiles"]>>} */
  const rangeReads = new Map()
  let turnRequest = 0
  /** @type {Set<string>} */
  let turnPaths = new Set()
  let allowed = new Set()
  let commitsRequest = 0
  let version = ""
  /** @type {string|undefined} */
  let branch
  let latest = 0
  let last = 0
  let closed = false
  /** @type {Set<number>} */
  const pending = new Set()
  /** @type {Set<number>} */
  const cancelled = new Set()
  /** @param {string} key @param {{directory:string,from:string,to:string}} input */
  function readRange(key, input) {
    const running = rangeReads.get(key)
    if (running) return running
    const task = rpc("gitRangeFiles", input)
      .then((result) => {
        if (!closed && allowed.has(key)) {
          if (ranges.size >= 8) ranges.delete(ranges.keys().next().value || "")
          ranges.set(key, new Map(result.files.map((file) => [file.path, file])))
        }
        return result
      })
      .finally(() => rangeReads.delete(key))
    rangeReads.set(key, task)
    return task
  }
  /** @param {number} id @param {unknown} method @param {Record<string,unknown>} input */
  async function read(id, method, input) {
    const directory = folder()
    if (method === "polishText") {
      const { text, kind, instructions } = input
      if (
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 65536 ||
        typeof instructions !== "string" ||
        instructions.length > 8000 ||
        kind !== (binding.tab === "changes" ? "commit" : "comment")
      )
        throw Error("Invalid polish request")
      return rpc("polishText", { text, kind: binding.tab === "changes" ? "commit" : "comment", instructions })
    }
    if (binding.tab !== "changes") {
      if (route?.panel !== "changes" || !route.repo || !route.number) throw new Error("Wrong PR")
      if (review && (method === "githubViewedFiles" || method === "githubSetViewed" || method === "githubCommentLines"))
        return review(method, input, () => !closed && !cancelled.has(id))
      if (!source) {
        if (method !== "githubPrFiles" || input.repo !== route.repo || input.number !== route.number)
          throw Error("Wrong PR")
        return rpc("githubPrFiles", { repo: route.repo, number: route.number })
      }
      if (
        source.repo !== route.repo ||
        source.number !== route.number ||
        method === "gitChanges" ||
        (method === "gitCommits" ? input.head !== source.headSha : method !== "gitRangeFiles" && input.mode !== "range")
      )
        throw Error("Wrong comparison")
    }
    if (input.directory !== directory) throw new Error("Wrong checkout")
    if (
      write &&
      binding.tab === "changes" &&
      typeof method === "string" &&
      ["checkShipping", "gitStage", "gitUnstage", "gitApplyPatch", "gitRevert", "gitDraftCommit", "gitCommit"].includes(
        method,
      )
    ) {
      const expected = version
      return write(method, input, files, version, () => !closed && !cancelled.has(id) && version === expected)
    }
    if (method === "lastTurn" && binding.tab === "changes" && turn) {
      turnRequest = id
      const result = await turn()
      if (!closed && turnRequest === id && !cancelled.has(id))
        turnPaths = new Set(result.filter((file) => file.status !== "D").map((file) => file.path))
      return result
    }
    if (method === "gitChanges") {
      latest = id
      const since = version && input.since === version ? version : undefined
      const result = await rpc("gitChanges", since ? { directory, since } : { directory })
      if (!closed && latest === id && !cancelled.has(id) && !result.unchanged) {
        version = result.version || ""
        // Distinguish a detached HEAD from the first read before Git responds.
        branch = result.branch ?? ""
        files = new Map(result.files.map((file) => [file.path, file]))
      }
      return result
    }
    if (method === "gitCommits") {
      commitsRequest = id
      // The current checkout and its PR determine the comparison. The page
      // cannot choose a different base, head or repository.
      const result = source?.commits ?? (await rpc("gitCommits", { directory, ...base?.(branch) }))
      if (!closed && commitsRequest === id && !cancelled.has(id)) {
        allowed = new Set(result.commits.map(({ sha }) => `${sha}^\n${sha}`))
        if (result.from && result.head) allowed.add(`${result.from}\n${result.head}`)
        for (const key of ranges.keys()) if (!allowed.has(key)) ranges.delete(key)
      }
      return result
    }
    const { path, mode, from, to } = input
    const key =
      typeof from === "string" && typeof to === "string" && !from.includes("\n") && !to.includes("\n")
        ? `${from}\n${to}`
        : ""
    const range = typeof from === "string" && typeof to === "string" && allowed.has(key) ? { from, to } : undefined
    if (method === "gitRangeFiles") {
      if (!range) throw new Error("Unlisted commits")
      return readRange(key, { directory, ...range })
    }
    if (method !== "gitFileDiff" && method !== "gitFileImage") throw new Error("Unsupported read")
    // When the range moves, files still on screen are read before the page asks for the new list.
    if (mode === "range" && range && !ranges.has(key)) await readRange(key, { directory, ...range })
    const list = mode === "range" ? ranges.get(key) : files
    const file = typeof path === "string" && list?.get(path)
    if (
      !file ||
      !relative(file.path) ||
      (file.oldPath && !relative(file.oldPath)) ||
      (mode !== "unstaged" && mode !== "staged" && mode !== "all" && mode !== "range")
    )
      throw new Error("Unlisted change")
    /** @type {RpcInput<"gitFileImage">} */
    const args = {
      directory,
      path: file.path,
      mode,
      untracked: file.unstaged === "?" && (mode === "unstaged" || mode === "all"),
      ...(mode === "range" ? range : {}),
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
    }
    if (method === "gitFileImage") return rpc("gitFileImage", args)
    return rpc("gitFileDiff", { ...args, ignoreWhitespace: input.ignoreWhitespace === true })
  }
  /** @param {unknown} message */
  async function receive(message) {
    if (closed || !object(message) || message.sessionId !== sessionId) return
    const { id, kind, method, input } = message
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return
    if (kind === "cancel") {
      if (pending.has(id)) cancelled.add(id)
      return
    }
    if (kind !== "read" || !object(input) || id <= last) return
    last = id
    const reply = { kind: "result", sessionId, id }
    if (pending.size >= 12) {
      send({ ...reply, error: "Too many pending reads." })
      return
    }
    pending.add(id)
    const active = () => !closed && !cancelled.has(id)
    try {
      const value = await read(id, method, input)
      if (active() && !send({ ...reply, value })) send({ ...reply, error: "The response is too large." })
    } catch {
      if (active()) send({ ...reply, error: "Could not read this change." })
    } finally {
      pending.delete(id)
      cancelled.delete(id)
    }
  }
  return {
    receive,
    /** The page moved to other PR commits or another folder.
     * @param {{source?:import("./changes-source").Source,review?:ReturnType<typeof import("./changes-review").diffReview>}} next */
    update(next) {
      source = next.source
      review = next.review
    },
    /** @param {string} path */
    canOpen(path) {
      if (closed || binding.tab !== "changes" || !relative(path)) return false
      const file = files.get(path)
      if (file) return (file.unstaged ?? file.staged) !== "D"
      if (turnPaths.has(path)) return true
      for (const range of ranges.values()) {
        const entry = range.get(path)
        if (entry && entry.staged !== "D") return true
      }
      return false
    },
    close() {
      closed = true
      turnPaths.clear()
      files.clear()
      ranges.clear()
      allowed.clear()
    },
  }
}
module.exports = { changesReads }
