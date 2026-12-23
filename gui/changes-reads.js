const { AccountChanged, isPosting } = require("./changes-review")
const { panelRoute } = require("./panel-history")
/** @param {unknown} value @returns {value is Record<string,unknown>} */
function object(value) {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** @param {string} path */
function relative(path) {
  return !/^(?:[\\/]|[a-z]:)/i.test(path) && !path.includes("\0") && !path.split(/[\\/]/).includes("..")
}

/** @typedef {{from?:string,head?:string,baseSha?:string}} Compared */
/** The comparison whose files this read lists, unless that's only some of its commits. GitHub's own diff names its last
 * commit in the reply. @param {unknown} method @param {Record<string,unknown>} input @param {Compared} [compared]
 * @returns {{head?:string,baseSha?:string}|undefined} */
function fullDiff(method, input, compared) {
  if (method === "githubPrFiles") return {}
  if (method === "gitRangeFiles" && compared?.head && input.to === compared.head && input.from === compared.from)
    return { head: compared.head, baseSha: compared.baseSha }
}
/** The last commit of the diff in this answer. @param {{head?:string}} diff @param {unknown} value */
function diffHead(diff, value) {
  if (diff.head) return diff.head
  if (object(value) && value.ok === true && typeof value.headSha === "string") return value.headSha
}

/** @typedef {(method:unknown,input:Record<string,unknown>,current:()=>boolean,diffPaths?:import("./changes-review").DiffPaths,commits?:{head?:string,baseSha?:string})=>Promise<unknown>} Review */
// Resolve file metadata and write scope from this binding's most recent Git list.
/** @param {Rpc} rpc @param {import("./changes-embed").Binding} binding @param {(message:unknown)=>boolean} send
 * @param {{source?:import("./changes-source").Source, turn?:()=>ReturnType<typeof import("./changes-turn").lastTurn>,
 * review?:Review,write?:ReturnType<typeof import("./changes-write").workingWrites>,
 * base?:(branch?:string)=>{base?:string,baseSha?:string}|undefined,late?:(method:unknown,input:Record<string,unknown>,value:unknown)=>void,
 * quote?:(input:Record<string,unknown>)=>boolean,drew?:(diff:{head?:string,baseSha?:string,state:import("./pr-revision").DiffState})=>void}} [options]
 * `late` hears results that arrive after the page was left, and `drew` how reading all of a PR's or branch's changes went. */
function changesReads(rpc, binding, send, { source, turn, review, write, base, late, quote, drew } = {}) {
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
  /** What the commits last listed run between. @type {Compared|undefined} */
  let compared
  let diffs = 0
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
  /** GitHub's own diff of the PR, as last read. @type {{head?:string,paths:Set<string>}|undefined} */
  let githubDiff
  let githubReads = 0
  /** @type {import("./changes-review").DiffPaths} */
  async function diffPaths(head) {
    if (binding.tab !== "changes" && !source) return githubDiff?.head === head ? githubDiff.paths : undefined
    if (!compared?.from || compared.head !== head) return
    const { from } = compared
    const key = `${from}\n${head}`
    if (!ranges.has(key)) await readRange(key, { directory: folder(), from, to: head })
    const list = ranges.get(key)
    return list && new Set(list.keys())
  }
  /** @param {number} id @param {unknown} method @param {Record<string,unknown>} input */
  async function reviewed(id, method, input) {
    try {
      if (!review) throw Error("Loom couldn't verify the pull request.")
      // Its tab was left and opened again, which offers the text once more in case the first one fails.
      if (method === "githubCommentLines" && isPosting(input))
        throw Error("The same comment is still being posted. Its text goes from here once GitHub has it.")
      return await review(method, input, () => !closed && !cancelled.has(id), diffPaths, compared)
    } catch (error) {
      if (method === "githubViewedFiles") throw error
      // Refused before it was sent, unlike a write whose reply was lost.
      const why = error instanceof Error ? error.message : ""
      const output = method === "githubCommentLines" ? `The comment wasn't sent. ${why}`.trim() : why
      return { ok: false, output, ...(error instanceof AccountChanged ? { account: true } : {}) }
    }
  }
  /** @param {number} id @param {unknown} method @param {Record<string,unknown>} input */
  async function read(id, method, input) {
    const directory = folder()
    if (method === "attachQuote" && quote) return quote(input)
    if (method === "polishText") {
      const { text, kind, instructions } = input
      if (
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 65536 ||
        typeof instructions !== "string" ||
        instructions.length > 8000 ||
        (kind !== "comment" && (kind !== "commit" || binding.tab !== "changes"))
      )
        throw Error("Invalid polish request")
      return rpc("polishText", { text, kind, instructions })
    }
    const reviews = method === "githubViewedFiles" || method === "githubSetViewed" || method === "githubCommentLines"
    if (reviews) return reviewed(id, method, input)
    if (binding.tab !== "changes") {
      if (route?.panel !== "changes" || !route.repo || !route.number) throw new Error("Wrong PR")
      if (!source) {
        if (method !== "githubPrFiles" || input.repo !== route.repo || input.number !== route.number)
          throw Error("Wrong PR")
        const token = ++githubReads
        const result = await rpc("githubPrFiles", { repo: route.repo, number: route.number })
        if (result.ok && token === githubReads)
          githubDiff = { head: result.headSha, paths: new Set(result.files.map((file) => file.path)) }
        return result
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
      return write(
        method,
        input,
        files,
        version,
        (edited) => !closed && !cancelled.has(id) && (edited || version === expected),
      )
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
        compared = { from: result.from, head: result.head, baseSha: result.baseSha }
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
      const busy = "Too many pending reads."
      const comment = method === "githubCommentLines"
      send(
        comment
          ? { ...reply, value: { ok: false, output: `The comment wasn't sent. ${busy}` } }
          : { ...reply, error: busy },
      )
      return
    }
    pending.add(id)
    const left = () => closed
    const active = () => !left() && !cancelled.has(id)
    const diff = fullDiff(method, input, compared)
    const attempt = diff ? ++diffs : 0
    /** Only the latest attempt says how the diff stands. @param {import("./pr-revision").DiffState} state @param {string} [head] */
    const report = (state, head) => {
      if (diff && attempt === diffs && !left()) drew?.({ ...diff, ...(head ? { head } : {}), state })
    }
    report("loading")
    try {
      const value = await read(id, method, input)
      if (left()) late?.(method, input, value)
      // The page only stops waiting for a full diff once it took too long, and then shows an error.
      if (!active()) return report("failed")
      const head = diff && diffHead(diff, value)
      if (!send({ ...reply, value })) {
        report("failed", head)
        return void send({ ...reply, error: "The response is too large." })
      }
      report(head ? "shown" : "failed", head)
    } catch {
      report("failed")
      if (active()) send({ ...reply, error: "Could not read this change." })
    } finally {
      pending.delete(id)
      cancelled.delete(id)
    }
  }
  return {
    receive,
    /** The page moved to other PR commits or another folder.
     * @param {{source?:import("./changes-source").Source,review?:Review}} next */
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
