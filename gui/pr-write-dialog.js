const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { reviewWrites } = require("./pr-write")
const { prKey } = require("./generated/pr-queue")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {import("./pr-write").Intent} Intent */
/** @param {WindowContext} ctx @param {Rpc} rpc @param {()=>void} exit @param {(pr:Detail)=>void} refresh */
function writeDialog(ctx, rpc, exit, refresh) {
  const form = scrollFades(ctx)
  const { Dialog, Sessions, Server, Toast } = ctx.services
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  const id = "pr-write"
  const routed = () => (Sessions.Routed()?.serverId === "local" ? Sessions.Routed()?.id : undefined)
  const writes = reviewWrites(rpc, routed)
  /** @type {Map<string,{text:string,initial:string}>} */
  const drafts = new Map()
  /** @type {{pr:Detail,session:string,intent:Intent,key:string,stale:boolean}|undefined} */
  let current
  let busy = false
  let error = ""
  function dismiss() {
    if (current?.intent.draft) {
      const {
        key,
        intent: { draft },
      } = current
      const text = editor.Text()
      drafts.delete(key)
      if (text && text !== draft.initial) drafts.set(key, { text, initial: draft.initial })
      if (drafts.size > 30) drafts.delete(drafts.keys().next().value || "")
    }
    current = undefined
  }
  function close() {
    dismiss()
    if (Dialog.IsOpen(id)) Dialog.Close()
  }
  async function save(alternative = false) {
    const item = current
    if (!item || item.stale || busy || !Dialog.IsOpen(id)) return
    const intent = alternative ? item.intent.alternative : item.intent
    if (!intent) return
    busy = true
    error = ""
    changed.Fire()
    try {
      const ok = await writes.submit(
        item.pr,
        item.session,
        intent,
        editor.Text(),
        () => current === item && Dialog.IsOpen(id),
      )
      if (!ok) return
      drafts.delete(item.key)
      if (current === item) {
        current = undefined
        Dialog.Close()
      }
      Toast.Show({ title: intent.success || "Updated on GitHub", description: prKey(item.pr) })
      refresh(item.pr)
    } catch (cause) {
      const message = (cause instanceof Error ? cause.message : String(cause)).slice(0, 2000)
      if (current === item) error = message
      else Toast.Error(message)
    } finally {
      busy = false
      changed.Fire()
    }
  }
  /** @param {Detail} pr @param {Intent} intent */
  function open(pr, intent) {
    const session = routed()
    if (!session || busy || current) return
    const key = [session, prKey(pr), pr.viewer, intent.draft?.key].join("\n")
    const saved = drafts.get(key)
    exit()
    task.defer(() => {
      if (session !== routed() || Dialog.AnyOpen() || current) return
      current = { session, pr, intent, key, stale: false }
      error = ""
      if (saved && intent.draft && saved.initial !== intent.draft.initial) {
        error = "The original changed while you were editing. Copy your draft, discard it and start a new edit."
        current.stale = true
        current.intent = { ...intent, draft: { ...intent.draft, initial: saved.initial } }
      }
      editor.SetText(saved?.text ?? intent.draft?.initial ?? "")
      Dialog.Open(id)
      if (intent.draft)
        task.defer(() => {
          if (Dialog.IsOpen(id)) editor.Focus()
        })
    })
  }
  ctx.AddDialog({
    id,
    title: "GitHub",
    size: "large",
    onDismiss: dismiss,
    render: () => {
      changed.Version()
      if (!current) return ui.col({}, [])
      const { pr, intent } = current
      return form.frame({ key: "loom-write-form", w: "full", h: "full", pad: 16, gap: 10, scrollY: true }, [
        ui.text(intent.title, { size: 16, weight: "semibold" }),
        ui.text(`${prKey(pr)} · ${pr.branch} · ${pr.headSha.slice(0, 8)} · @${pr.viewer || "unknown"}`, {
          size: 13,
          color: "text-muted",
          w: "full",
          wrap: true,
        }),
        ui.text(intent.context, { size: 13, w: "full", wrap: true }),
        ...(busy ? [] : intent.options?.(() => changed.Fire()) || []),
        ...(intent.draft
          ? [
              ui.field({
                key: "loom-write-body",
                editor,
                w: "full",
                multiline: true,
                minH: 110,
                readOnly: busy,
                placeholder: "Write a comment",
                onSubmit: () => void save(),
              }),
            ]
          : []),
        ...(error
          ? [ui.text(error, { key: "loom-write-error", size: 13, w: "full", wrap: true, color: "status-danger" })]
          : []),
        ui.row({ w: "full", gap: 6, wrap: true }, [
          ui.button({ key: "loom-write-cancel", text: busy ? "Close" : "Cancel", onPress: close }),
          ...(intent.draft
            ? [
                ui.button({
                  key: "loom-write-discard",
                  text: "Discard draft",
                  disabled: busy,
                  variant: "ghost-muted",
                  onPress: () => {
                    if (current) drafts.delete(current.key)
                    current = undefined
                    Dialog.Close()
                  },
                }),
              ]
            : []),
          ...(intent.alternative
            ? [
                ui.button({
                  key: "loom-write-alternative",
                  text: intent.alternative.action,
                  disabled: busy || current.stale,
                  onPress: () => void save(true),
                }),
              ]
            : []),
          ui.button({
            key: "loom-write-confirm",
            text: busy ? "Saving…" : intent.action,
            variant: intent.danger ? "danger" : "neutral",
            disabled: busy || current.stale,
            onPress: () => void save(),
          }),
        ]),
      ])
    },
  })
  Sessions.RoutedChanged.Connect(() => {
    if (current && current.session !== routed()) close()
  })
  Server.Connected.Connect((connected) => {
    if (!connected && current) close()
  })
  ctx.Disposing.Connect(() => {
    current = undefined
    drafts.clear()
  })
  return open
}
module.exports = { writeDialog }
