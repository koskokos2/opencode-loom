const ui = require("@opencode/ui")
const { busyButtons } = require("./busy-buttons")
const { reviewWrites, unconfirmed } = require("./pr-write")
const { prKey } = require("./generated/pr-queue")
const { readingWidth, rule } = require("./pr-parts")
const { polishField } = require("./pr-polish")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {import("./pr-write").Intent} Intent */
/** Which button is saving the form. @typedef {"confirm"|"alternative"} Pressed */
/** @param {Detail} pr @param {string} target */
const targetKey = (pr, target) => prKey(pr) + "\n" + target
/** @param {Detail} pr @param {Intent} intent */
const keyOf = (pr, intent) => targetKey(pr, intent.target ?? intent.title + "\n" + intent.context)
/** @param {unknown} cause */
const reason = (cause) => (cause instanceof Error ? cause.message : String(cause)).slice(0, 2000)
/** GitHub may have the change, so what it has is read again. @param {WindowContext["services"]["Toast"]} Toast @param {Detail} pr
 * @param {(pr:Detail)=>void} refresh @param {string} message Shown unless the form still says it. */
function lost(Toast, pr, refresh, message) {
  if (message) Toast.Show({ title: message, description: prKey(pr) })
  refresh(pr)
}
/** The lines under a dialog's title. @param {Detail} pr @param {Intent} intent */
function describe(pr, intent) {
  const note = typeof intent.note === "string" ? [{ text: intent.note }] : intent.note
  if (note) return [ui.rich(note, { size: 12, lineHeight: 17, color: "text-muted", w: "full", wrap: true })]
  return [`${prKey(pr)} · ${pr.branch} · ${pr.headSha.slice(0, 8)} · @${pr.viewer || "unknown"}`, intent.context].map(
    (line) => ui.text(line, { size: 13, lineHeight: 20, color: "text-muted", w: "full", wrap: true }),
  )
}
/** @param {WindowContext} ctx @param {Rpc} rpc @param {()=>void} exit @param {(pr:Detail)=>void} refresh @param {(pr:Detail)=>boolean} visible
 * @param {(pr:Detail)=>Detail} [shown] The PR as the panel has it now. */
function writeDialog(ctx, rpc, exit, refresh, visible, shown = (pr) => pr) {
  const { Dialog, Sessions, Server, Toast } = ctx.services
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  const polish = polishField(ctx, rpc, editor, () => changed.Fire())
  const id = "pr-write"
  const routed = () => (Sessions.Routed()?.serverId === "local" ? Sessions.Routed()?.id : undefined)
  const writes = reviewWrites(rpc)
  /** @type {Map<string,{text:string,initial:string}>} */
  const drafts = new Map()
  /** @type {{pr:Detail,session:string,intent:Intent,key:string,stale:boolean,busy:Pressed|undefined,focus?:boolean}|undefined} */
  let current
  // What is being sent, including forms that have been closed since. Other actions stay available.
  /** The action being sent, by what it changes. @type {Map<string,string>} */
  const sending = new Map()
  let errorText = ""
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
    polish.reset()
    current = undefined
    changed.Fire()
  }
  function close() {
    dismiss()
    if (Dialog.IsOpen(id)) Dialog.Close()
  }
  /** @param {NonNullable<typeof current>} item */
  const onScreen = (item) => current === item && (item.intent.inline ? visible(item.pr) : Dialog.IsOpen(id))
  /** @param {Detail} pr */
  const waiting = (pr) => void Toast.Show({ title: "Still saving your last change", description: prKey(pr) })
  async function save(alternative = false) {
    const item = current
    if (!item || item.stale || item.busy || polish.busy() || !onScreen(item)) return
    const intent = alternative ? item.intent.alternative : item.intent
    if (!intent) return
    const { pr } = item
    const target = keyOf(pr, item.intent)
    const text = editor.Text()
    item.busy = alternative ? "alternative" : "confirm"
    sending.set(target, intent.action)
    errorText = ""
    changed.Fire()
    try {
      await writes.submit(pr, intent, text)
      drafts.delete(item.key)
      intent.applied?.(shown(pr), text)
      if (current === item) {
        current = undefined
        if (Dialog.IsOpen(id)) Dialog.Close()
      }
      if (!intent.quiet) Toast.Show({ title: intent.success || "Updated on GitHub", description: prKey(pr) })
      refresh(pr)
    } catch (cause) {
      if (current === item) errorText = reason(cause)
      if (unconfirmed(reason(cause))) lost(Toast, pr, refresh, onScreen(item) ? "" : reason(cause))
      else if (!onScreen(item)) Toast.Error(`${prKey(pr)}: ${reason(cause)}`)
    } finally {
      item.busy = undefined
      sending.delete(target)
      changed.Fire()
    }
  }
  /** A one-click action, which leaves an open reply or edit as it is. @param {Detail} pr @param {Intent} intent */
  async function run(pr, intent) {
    const target = keyOf(pr, intent)
    if (sending.has(target)) return waiting(pr)
    sending.set(target, intent.action)
    changed.Fire()
    try {
      await writes.submit(pr, intent, "")
      intent.applied?.(shown(pr), "")
      if (!intent.quiet) Toast.Show({ title: intent.success || "Updated on GitHub", description: prKey(pr) })
      refresh(pr)
    } catch (cause) {
      if (unconfirmed(reason(cause))) lost(Toast, pr, refresh, reason(cause))
      else Toast.Error(visible(pr) ? reason(cause) : `${prKey(pr)}: ${reason(cause)}`)
    } finally {
      sending.delete(target)
      changed.Fire()
    }
  }
  /** @param {Detail} pr @param {Intent} intent */
  async function open(pr, intent) {
    const session = routed()
    if (!session || !visible(pr)) return
    if (intent.direct) return run(pr, intent)
    if (current && !current.intent.inline) return
    // An interrupted Request changes summary is offered again from any session in the window.
    const place = intent.draft?.key === "request" ? "" : session
    const key = [place, prKey(pr), pr.viewer, intent.draft?.key].join("\n")
    if (current) {
      // Comment toggles the new-comment form; other actions focus their open form.
      if (current.key === key) return intent.inline === "compose" ? close() : editor.Focus()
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
          title: "Discard your edit?",
          body: "You're editing another comment. Your changes to it haven't been saved.",
          confirmLabel: "Discard",
          destructive: true,
        })
        if (!ok || previous !== current || session !== routed() || !visible(pr)) return
        drafts.delete(previous.key)
        current = undefined
      } else dismiss()
    }
    // A form closed while it was sending. Its draft is only dropped once GitHub has it.
    if (sending.has(keyOf(pr, intent))) return waiting(pr)
    const saved = drafts.get(key)
    const start = () => {
      if (session !== routed() || current || !visible(pr)) return
      current = { session, pr, intent, key, stale: false, busy: undefined, focus: !!intent.inline }
      intent.opened?.()
      errorText = ""
      if (saved && intent.draft && saved.initial !== intent.draft.initial) {
        errorText = "The original changed while you were editing. Copy your draft, discard it and start a new edit."
        current.stale = true
        current.intent = { ...intent, draft: { ...intent.draft, initial: saved.initial } }
      }
      polish.reset()
      editor.SetText(saved?.text ?? intent.draft?.initial ?? "")
      if (intent.inline) return changed.Fire()
      Dialog.Open(id)
      if (intent.draft)
        task.defer(() => {
          if (Dialog.IsOpen(id)) editor.Focus()
        })
    }
    if (intent.inline) return start()
    exit()
    task.defer(() => {
      if (!Dialog.AnyOpen()) start()
    })
  }
  function render() {
    changed.Version()
    if (!current) return ui.col({}, [])
    const { pr, intent, busy } = current
    const inline = !!intent.inline
    const target = intent.inline || ""
    const editing = inline && target !== "compose" && !target.startsWith("reply:")
    const update = () => changed.Fire()
    const saving = busy === "confirm"
    const blocked = !!busy || current.stale
    const tools = (!busy && intent.actionTools?.(update)) || []
    const confirm =
      intent.tone === "merge"
        ? mergeButton(intent.action, blocked, buttons.spins("loom-write-confirm", saving), () => void save(), tools)
        : buttons.button({
            key: "loom-write-confirm",
            text: intent.action,
            size: inline ? "small" : undefined,
            // Desktop's confirm uses the contrast button; dialogs with a text field submit.
            variant: intent.danger ? "danger" : inline || intent.draft ? "submit" : "primary",
            autofocus: !inline && !intent.draft && !intent.danger,
            busy: saving,
            disabled: blocked,
            onPress: () => void save(),
          })
    const footer = ui.row(
      { w: "full", maxW: inline ? readingWidth : undefined, gap: inline ? 6 : 8, align: "center", wrap: true },
      [
        ui.box({ grow: 1 }, []),
        ui.button({
          key: "loom-write-cancel",
          text: busy ? "Close" : "Cancel",
          onPress: close,
          variant: inline ? "ghost-muted" : "ghost",
          autofocus: !inline && !!intent.danger,
          size: inline ? "small" : undefined,
        }),
        ...(intent.draft && (!inline || current.stale) && drafts.has(current.key)
          ? [
              ui.button({
                key: "loom-write-discard",
                text: "Discard draft",
                size: inline ? "small" : undefined,
                disabled: !!busy,
                variant: "ghost",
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
              buttons.button({
                key: "loom-write-alternative",
                text: intent.alternative.action,
                size: inline ? "small" : undefined,
                variant: "outline",
                busy: busy === "alternative",
                disabled: blocked,
                onPress: () => void save(true),
              }),
            ]
          : []),
        ...(intent.tone === "merge" ? [confirm] : [confirm, ...tools]),
      ],
    )
    const field = intent.draft
      ? [
          polish.wrap(
            ui.field({
              key: "loom-write-body",
              editor,
              w: "full",
              maxW: inline ? readingWidth : undefined,
              multiline: true,
              minH: inline ? 60 : 110,
              maxH: inline ? (editing ? 480 : 200) : undefined,
              readOnly: !!busy || polish.busy(),
              placeholder: intent.placeholder || "Write a comment",
              keys: polish.keys(),
              onSubmit: () => void save(),
            }),
          ),
        ]
      : []
    const error = errorText
      ? [ui.text(errorText, { key: "loom-write-error", size: 13, w: "full", wrap: true, color: "status-danger" })]
      : []
    if (inline) return inlineForm(target, editing, [...field, ...error, footer])
    // Laid out as Desktop's dialog: a 16-point header with title and description,
    // the fields, then a right-aligned footer.
    const options = busy ? [] : intent.options?.(update) || []
    const fields = [...options, ...field, ...error]
    return ui.col({ key: "loom-write-form", w: "full" }, [
      ui.col({ w: "full", pad: 16, gap: 4 }, [
        ui.text(intent.title, {
          size: 15,
          lineHeight: 20,
          weight: "medium",
          color: "text-strong",
          w: "full",
          wrap: true,
        }),
        ...describe(pr, intent),
      ]),
      ...(fields.length ? [ui.col({ w: "full", px: 16, gap: 8 }, fields)] : []),
      ui.row({ w: "full", pad: 16 }, [footer]),
    ])
  }
  ctx.AddDialog({ id, size: "normal", radius: 12, hideScrollbar: true, onDismiss: dismiss, render })
  /** @param {Detail} pr @param {import("./pr-scroll").Row[]} rows */
  function inlineEditor(pr, rows) {
    changed.Version()
    const item = current
    if (!item?.intent.inline || item.session !== routed() || item.pr.id !== pr.id || item.pr.viewer !== pr.viewer)
      return
    // Submitting checks the thread against what's on screen, so a reply that arrived meanwhile counts as read.
    if (item.pr !== pr && !item.busy) {
      item.pr = pr
      item.intent = item.intent.follow?.(pr) ?? item.intent
    }
    const index = rows.findIndex((row) => row.id === item.intent.inline || row.reply === item.intent.inline)
    if (index < 0) return
    if (item.focus) {
      item.focus = false
      task.delay(0.05, () => {
        if (current === item && visible(pr)) editor.Focus()
      })
    }
    // A reply opens above its thread's footer; an edit or new comment follows its row.
    const at = rows[index].reply === item.intent.inline ? index : index + 1
    rows.splice(at, 0, { id: "editor:" + item.intent.inline, render: () => [render()] })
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
    /** The action still being sent on `target`, such as a thread. */
    sending: (/** @type {Detail} */ pr, /** @type {string} */ target) => sending.get(targetKey(pr, target)),
    version: () => changed.Version(),
    editing: () => (current?.intent.inline && current.session === routed() ? current.intent.inline : ""),
  }
}
/** An edit takes the comment body's place; a reply or new comment is a tinted band.
 * @param {string} target @param {boolean} editing @param {UiNode[]} children */
function inlineForm(target, editing, children) {
  const key = "loom-inline-editor"
  if (editing) {
    // Thread edits are keyed thread:comment and sit under the name at 44; conversation edits at 58.
    const pl = target.includes(":") ? 44 : 58
    return ui.col({ key, w: "full", gap: 7, pl, pr: 16, pt: 2, pb: 9 }, children)
  }
  return ui.col({ key, w: "full", px: 16, py: 10, gap: 7, fill: "#80808006", shrink: false }, [
    rule(target === "compose" ? "bottom" : "top"),
    ...children,
  ])
}
// Merge confirms with a green split button: the action, then the method caret.
/** @param {string} label @param {boolean} disabled @param {boolean} spins @param {()=>void} onPress @param {UiNode[]} tools */
function mergeButton(label, disabled, spins, onPress, tools) {
  return ui.row(
    {
      h: 30,
      radius: 6,
      align: "center",
      clip: true,
      border: "#3fb95066",
      fill: "#3fb95024",
      opacity: disabled ? 0.5 : undefined,
    },
    [
      ui.row(
        {
          key: "loom-write-confirm",
          role: "button",
          label,
          focusable: true,
          disabled,
          h: "full",
          px: 14,
          gap: 6,
          align: "center",
          hover: "#3fb9503d",
          onPress,
        },
        [
          ...(spins ? [ui.loader({ size: 14 })] : []),
          ui.text(label, { size: 13, weight: "medium", color: "status-success", noWrap: true }),
        ],
      ),
      ...(tools.length ? [ui.box({ w: 1, h: "full", fill: "#3fb95066" }, []), ...tools] : []),
    ],
  )
}
module.exports = { writeDialog }
