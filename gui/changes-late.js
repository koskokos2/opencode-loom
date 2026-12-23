const { unconfirmed } = require("./pr-write")
/** @typedef {import("./changes-embed").Binding} Binding */
/** @typedef {{kind:"lateMessage",message:string,typed:string}|{kind:"lateComment",text:string,to?:"agent",path:unknown,line?:unknown,side?:unknown,startLine?:unknown,startSide?:unknown}} Late `message` replaces what's in the commit box if that is still `typed`. The comment `text` on those lines is on GitHub, or in the message box with `to`, so it's no longer unsent. */

const KEPT = 20
/** Holds what a draft, commit or PR comment did to the text typed for it when its tab was left before it finished. It
 * goes back to the same tab only, and a rocket stops rather than commit out of sight.
 * @param {WindowContext} ctx @param {(binding:Binding,message:object)=>boolean} send Whether that tab is shown and took the message. */
function lateMessages(ctx, send) {
  const { Toast } = ctx.services
  /** @type {Map<string,Late[]>} */
  const kept = new Map()
  /** @param {Binding} binding */
  const keyOf = ({ sessionId, directory, tab }) => JSON.stringify([sessionId, directory, tab])
  /** Drafts chosen from their notice, by folder. Any session's Git changes there takes one. @type {Map<string,string>} */
  const chosen = new Map()
  /** @param {Binding} binding */
  function deliver(binding) {
    const draft = binding.tab === "changes" ? chosen.get(binding.directory) : undefined
    if (draft && send(binding, { kind: "useDraft", message: draft })) chosen.delete(binding.directory)
    const key = keyOf(binding)
    const waiting = kept.get(key)?.filter((late) => !send(binding, late))
    if (waiting?.length) kept.set(key, waiting)
    else kept.delete(key)
  }
  /** @param {Binding} binding @param {Late} late */
  function keep(binding, late) {
    const key = keyOf(binding)
    const others = (kept.get(key) ?? []).filter((item) => late.kind === "lateComment" || item.kind !== late.kind)
    kept.delete(key)
    kept.set(key, [...others, late].slice(-KEPT))
    if (kept.size > KEPT) kept.delete(kept.keys().next().value ?? "")
    deliver(binding)
  }
  /** A draft describes nothing that's left once the folder's changes are committed. @param {string} directory */
  function committed(directory) {
    for (const [key, list] of kept) {
      /** @type {unknown} */
      const place = JSON.parse(key)
      if (!Array.isArray(place) || place[1] !== directory) continue
      const left = list.filter((late) => late.kind !== "lateMessage" || !late.message)
      if (left.length) kept.set(key, left)
      else kept.delete(key)
    }
  }
  /** @param {string} directory @param {string} message @param {Binding|undefined} shown The tab on screen, if any. */
  function use(directory, message, shown) {
    chosen.delete(directory)
    chosen.set(directory, message)
    if (chosen.size > KEPT) chosen.delete(chosen.keys().next().value ?? "")
    if (shown) deliver(shown)
    if (chosen.has(directory))
      Toast.Show({ title: "Draft kept", description: "Open Git changes in its folder to use it." })
  }
  /** @param {Record<string,unknown>} input */
  const spot = ({ path, line, side, startLine, startSide }) => ({ path, line, side, startLine, startSide })
  /** @param {Binding} binding @param {unknown} method @param {Record<string,unknown>} input @param {unknown} value */
  function arrived(binding, method, input, value) {
    if (method === "attachQuote" && value === true && typeof input.comment === "string" && input.comment)
      return keep(binding, { kind: "lateComment", text: input.comment, to: "agent", ...spot(input) })
    if (!value || typeof value !== "object") return
    if (method === "gitDraftCommit") {
      if (!("message" in value) || typeof value.message !== "string" || !value.message) return
      if ("outdated" in value && value.outdated === true)
        return void Toast.Show({
          title: input.shipping === true ? "Commit & Push stopped" : "Draft left out",
          description: "A commit was made in its folder while the message was drafted.",
        })
      if (typeof input.typed === "string")
        keep(binding, { kind: "lateMessage", message: value.message, typed: input.typed })
      if (input.shipping === true)
        Toast.Show({
          title: "Commit & Push stopped",
          description:
            "Git changes was left while the message was drafted. The draft is kept there. Nothing was committed.",
        })
    }
    if (method === "gitCommit" && "committed" in value && value.committed === true) {
      if (typeof input.message === "string") keep(binding, { kind: "lateMessage", message: "", typed: input.message })
      if ("ok" in value && value.ok === true)
        Toast.Show({ title: "pushed" in value && value.pushed === true ? "Committed and pushed" : "Committed" })
    }
    if (method === "githubCommentLines" && "ok" in value && value.ok === true && typeof input.body === "string") {
      keep(binding, { kind: "lateComment", text: input.body, ...spot(input) })
      Toast.Show({ variant: "success", title: `Commented on PR #${String(input.number)}` })
    }
    if (method === "githubCommentLines" && "output" in value && typeof value.output === "string")
      if (unconfirmed(value.output)) Toast.Show({ title: "No confirmation from GitHub", description: value.output })
  }
  return { arrived, deliver, committed, use }
}
module.exports = { lateMessages }
