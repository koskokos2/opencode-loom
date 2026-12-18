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
/** @param {Rpc} rpc @param {import("./changes-embed").Binding} binding @param {(message:unknown)=>boolean} send @param {import("./changes-source").Source} [source] @param {()=>Promise<unknown>} [turn] @param {ReturnType<typeof import("./changes-review").diffReview>} [review] @param {ReturnType<typeof import("./changes-write").workingWrites>} [write] */
function changesReads(rpc, binding, send, source, turn, review, write) {
  const { sessionId } = binding
  const directory = source?.directory ?? binding.directory
  const route = panelRoute(binding.tab)
  /** @type {Map<string,import("../src/rpc/git-types").ChangedFile>} */
  let files = new Map()
  /** @type {Map<string, typeof files>} */
  const ranges = new Map()
  let allowed = new Set()
  let commitsRequest = 0
  let version = ""
  let latest = 0
  let last = 0
  let closed = false
  /** @type {Set<number>} */
  const pending = new Set()
  /** @type {Set<number>} */
  const cancelled = new Set()
  /** @param {number} id @param {unknown} method @param {Record<string,unknown>} input */
  async function read(id, method, input) {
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
      ["gitStage", "gitUnstage", "gitApplyPatch", "gitRevert", "gitDraftCommit", "gitCommit"].includes(method)
    ) {
      const expected = version
      return write(method, input, files, version, () => !closed && !cancelled.has(id) && version === expected)
    }
    if (method === "lastTurn" && binding.tab === "changes" && turn) return turn()
    if (method === "gitChanges") {
      latest = id
      const since = version && input.since === version ? version : undefined
      const result = await rpc("gitChanges", since ? { directory, since } : { directory })
      if (!closed && latest === id && !cancelled.has(id) && !result.unchanged) {
        version = result.version || ""
        files = new Map(result.files.map((file) => [file.path, file]))
      }
      return result
    }
    if (method === "gitCommits") {
      commitsRequest = id
      const result = source?.commits ?? (await rpc("gitCommits", { directory }))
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
      const result = await rpc("gitRangeFiles", { directory, ...range })
      if (!closed && !cancelled.has(id) && allowed.has(key)) {
        if (ranges.size >= 8) ranges.delete(ranges.keys().next().value || "")
        ranges.set(key, new Map(result.files.map((file) => [file.path, file])))
      }
      return result
    }
    if (method !== "gitFileDiff" && method !== "gitFileImage") throw new Error("Unsupported read")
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
    close() {
      closed = true
      files.clear()
      ranges.clear()
      allowed.clear()
    },
  }
}
module.exports = { changesReads }
