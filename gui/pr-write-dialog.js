const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { reviewWrites } = require("./pr-write")
const { prKey } = require("./generated/pr-queue")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {import("./pr-write").Intent} Intent */
/** @param {WindowContext} ctx @param {Rpc} rpc @param {()=>void} exit @param {(pr:Detail)=>void} refresh @param {(pr:Detail)=>boolean} visible */
function writeDialog(ctx, rpc, exit, refresh, visible) {
  const form = scrollFades(ctx)
  const { Dialog, Sessions, Server, Toast } = ctx.services
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  const id = "pr-write"
  const routed = () => (Sessions.Routed()?.serverId === "local" ? Sessions.Routed()?.id : undefined)
  const writes = reviewWrites(rpc, routed)
  /** @type {Map<string,{text:string,initial:string}>} */
  const drafts = new Map()
  /** @type {{pr:Detail,session:string,intent:Intent,key:string,stale:boolean,focus?:boolean}|undefined} */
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
    changed.Fire()
  }
  function close() {
    dismiss()
    if (Dialog.IsOpen(id)) Dialog.Close()
  }
  async function save(alternative = false) {
    const item = current
    if (!item || item.stale || busy) return
    const active = () =>
      current === item && (item.intent.inline || item.intent.direct ? visible(item.pr) : Dialog.IsOpen(id))
    if (!active()) return
    const intent = alternative ? item.intent.alternative : item.intent
    if (!intent) return
    busy = true
    error = ""
    changed.Fire()
    try {
      const ok = await writes.submit(item.pr, item.session, intent, editor.Text(), active)
      if (!ok) {
        if (current === item) dismiss()
        return
      }
      drafts.delete(item.key)
      if (current === item) {
        current = undefined
        if (Dialog.IsOpen(id)) Dialog.Close()
      }
      Toast.Show({ title: intent.success || "Updated on GitHub", description: prKey(item.pr) })
      refresh(item.pr)
    } catch (cause) {
      const message = (cause instanceof Error ? cause.message : String(cause)).slice(0, 2000)
      if (item.intent.direct) {
        current = undefined
        Toast.Error(message)
      } else if (current === item) error = message
      else Toast.Error(message)
    } finally {
      busy = false
      changed.Fire()
    }
  }
  /** @param {Detail} pr @param {Intent} intent */
  async function open(pr, intent) {
    const session = routed()
    if (!session || busy || (current && !current.intent.inline) || !visible(pr)) return
    const key = [session, prKey(pr), pr.viewer, intent.draft?.key].join("\n")
    if (current) {
      if (current.key === key) return editor.Focus()
      const previous = current
      const draft = previous.intent.draft
      if (
        draft?.key.startsWith("edit:") &&
        intent.draft?.key.startsWith("edit:") &&
        prKey(previous.pr) === prKey(pr) &&
        editor.Text().trimEnd() !== draft.initial.trimEnd()
      ) {
        exit()
        const ok = await Dialog.ConfirmAsync({
          title: "Discard changes?",
          body: "Discard your edit before editing another comment?",
          confirmLabel: "Discard edit",
          destructive: true,
        })
        if (!ok || previous !== current || session !== routed() || !visible(pr)) return
        drafts.delete(previous.key)
        current = undefined
      } else dismiss()
    }
    const saved = drafts.get(key)
    const start = () => {
      if (session !== routed() || current || !visible(pr)) return
      current = { session, pr, intent, key, stale: false, focus: !!intent.inline }
      error = ""
      if (saved && intent.draft && saved.initial !== intent.draft.initial) {
        error = "The original changed while you were editing. Copy your draft, discard it and start a new edit."
        current.stale = true
        current.intent = { ...intent, draft: { ...intent.draft, initial: saved.initial } }
      }
      editor.SetText(saved?.text ?? intent.draft?.initial ?? "")
      if (intent.direct) return void save()
      if (intent.inline) return changed.Fire()
      Dialog.Open(id)
      if (intent.draft)
        task.defer(() => {
          if (Dialog.IsOpen(id)) editor.Focus()
        })
    }
    if (intent.inline || intent.direct) return start()
    exit()
    task.defer(() => {
      if (!Dialog.AnyOpen()) start()
    })
  }
  function render() {
    changed.Version()
    if (!current) return ui.col({}, [])
    const { pr, intent } = current
    const inline = !!intent.inline
    const children = [
      ui.text(intent.title, { size: inline ? 13 : 16, weight: "semibold" }),
      ...(inline
        ? []
        : [
            ui.text(`${prKey(pr)} · ${pr.branch} · ${pr.headSha.slice(0, 8)} · @${pr.viewer || "unknown"}`, {
              size: 13,
              color: "text-muted",
              w: "full",
              wrap: true,
            }),
            ui.text(intent.context, { size: 13, w: "full", wrap: true }),
          ]),
      ...(busy ? [] : intent.options?.(() => changed.Fire()) || []),
      ...(intent.draft
        ? [
            ui.field({
              key: "loom-write-body",
              editor,
              w: "full",
              multiline: true,
              minH: inline ? 74 : 110,
              maxH: inline ? 180 : undefined,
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
        ui.button({
          key: "loom-write-cancel",
          text: busy ? "Close" : "Cancel",
          onPress: close,
          size: inline ? "small" : undefined,
        }),
        ...(intent.draft
          ? [
              ui.button({
                key: "loom-write-discard",
                text: "Discard draft",
                size: inline ? "small" : undefined,
                disabled: busy,
                variant: "ghost-muted",
                onPress: () => {
                  if (current) drafts.delete(current.key)
                  current = undefined
                  if (Dialog.IsOpen(id)) Dialog.Close()
                  changed.Fire()
                },
              }),
            ]
          : []),
        ...(intent.alternative
          ? [
              ui.button({
                key: "loom-write-alternative",
                text: intent.alternative.action,
                size: "small",
                disabled: busy || current.stale,
                onPress: () => void save(true),
              }),
            ]
          : []),
        ui.button({
          key: "loom-write-confirm",
          text: busy ? "Saving…" : intent.action,
          size: inline ? "small" : undefined,
          variant: intent.danger ? "danger" : "neutral",
          disabled: busy || current.stale,
          onPress: () => void save(),
        }),
      ]),
    ]
    return inline
      ? ui.col({ key: "loom-inline-editor", w: "full", pad: 8, gap: 6, radius: 8, fill: "surface-1" }, children)
      : form.frame({ key: "loom-write-form", w: "full", h: "full", pad: 16, gap: 10, scrollY: true }, children)
  }
  ctx.AddDialog({ id, title: "GitHub", size: "large", onDismiss: dismiss, render })
  /** @param {Detail} pr @param {import("./pr-scroll").Row[]} rows @param {boolean} virtual */
  function inlineEditor(pr, rows, virtual) {
    changed.Version()
    const item = current
    if (!item?.intent.inline || item.session !== routed() || item.pr.id !== pr.id || item.pr.viewer !== pr.viewer)
      return
    const index = rows.findIndex((row) => row.id === item.intent.inline || row.reply === item.intent.inline)
    if (index < 0) return
    if (item.focus) {
      item.focus = false
      task.delay(0.05, () => {
        if (current === item && visible(pr)) editor.Focus()
      })
    }
    if (virtual) return render()
    rows.splice(index + 1, 0, { id: "editor:" + item.intent.inline, render: () => [render()] })
  }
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
  return {
    open: (/** @type {Detail} */ pr, /** @type {Intent} */ intent) => void open(pr, intent),
    inline: inlineEditor,
  }
}
module.exports = { writeDialog }
