const ui = require("@opencode/ui")
const { reviewWrites } = require("./pr-write")
const { prKey } = require("./generated/pr-queue")
const { readingWidth, rule } = require("./pr-parts")
const { polishField } = require("./pr-polish")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {import("./pr-write").Intent} Intent */
/** @param {WindowContext} ctx @param {Rpc} rpc @param {()=>void} exit @param {(pr:Detail)=>void} refresh @param {(pr:Detail)=>boolean} visible */
function writeDialog(ctx, rpc, exit, refresh, visible) {
  const { Dialog, Sessions, Server, Toast } = ctx.services
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  const polish = polishField(ctx, rpc, editor, () => changed.Fire())
  const id = "pr-write"
  const routed = () => (Sessions.Routed()?.serverId === "local" ? Sessions.Routed()?.id : undefined)
  const writes = reviewWrites(rpc, routed)
  /** @type {Map<string,{text:string,initial:string}>} */
  const drafts = new Map()
  /** @type {{pr:Detail,session:string,intent:Intent,key:string,stale:boolean,focus?:boolean}|undefined} */
  let current
  let busy = false
  // A one-click action, which leaves an open reply or edit as it is.
  let acting = false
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
  async function save(alternative = false) {
    const item = current
    if (!item || item.stale || busy || acting || polish.busy()) return
    const active = () => current === item && (item.intent.inline ? visible(item.pr) : Dialog.IsOpen(id))
    if (!active()) return
    const intent = alternative ? item.intent.alternative : item.intent
    if (!intent) return
    busy = true
    errorText = ""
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
      if (!intent.quiet) Toast.Show({ title: intent.success || "Updated on GitHub", description: prKey(item.pr) })
      refresh(item.pr)
    } catch (cause) {
      const message = (cause instanceof Error ? cause.message : String(cause)).slice(0, 2000)
      if (current === item) errorText = message
      else Toast.Error(message)
    } finally {
      busy = false
      changed.Fire()
    }
  }
  /** @param {Detail} pr @param {string} session @param {Intent} intent */
  async function run(pr, session, intent) {
    acting = true
    changed.Fire()
    try {
      if (!(await writes.submit(pr, session, intent, "", () => visible(pr)))) return
      intent.applied?.()
      if (!intent.quiet) Toast.Show({ title: intent.success || "Updated on GitHub", description: prKey(pr) })
      refresh(pr)
    } catch (cause) {
      Toast.Error((cause instanceof Error ? cause.message : String(cause)).slice(0, 2000))
    } finally {
      acting = false
      changed.Fire()
    }
  }
  /** @param {Detail} pr @param {Intent} intent */
  async function open(pr, intent) {
    const session = routed()
    if (!session || busy || acting || (current && !current.intent.inline) || !visible(pr)) return
    if (intent.direct) return run(pr, session, intent)
    const key = [session, prKey(pr), pr.viewer, intent.draft?.key].join("\n")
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
    const saved = drafts.get(key)
    const start = () => {
      if (session !== routed() || current || !visible(pr)) return
      current = { session, pr, intent, key, stale: false, focus: !!intent.inline }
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
    const { pr, intent } = current
    const inline = !!intent.inline
    const target = intent.inline || ""
    const editing = inline && target !== "compose" && !target.startsWith("reply:")
    const update = () => changed.Fire()
    const label = busy ? intent.busy || "Saving…" : intent.action
    const tools = busy ? [] : intent.actionTools?.(update) || []
    const confirm =
      intent.tone === "merge"
        ? mergeButton(label, busy || acting || current.stale, () => void save(), tools)
        : ui.button({
            key: "loom-write-confirm",
            text: label,
            size: inline ? "small" : undefined,
            // Desktop's confirm uses the contrast button; dialogs with a text field submit.
            variant: intent.danger ? "danger" : inline || intent.draft ? "submit" : "primary",
            autofocus: !inline && !intent.draft && !intent.danger,
            disabled: busy || acting || current.stale,
            onPress: () => void save(),
          })
    const buttons = ui.row(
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
        ...(intent.draft && !inline && drafts.has(current.key)
          ? [
              ui.button({
                key: "loom-write-discard",
                text: "Discard draft",
                disabled: busy,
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
              ui.button({
                key: "loom-write-alternative",
                text: intent.alternative.action,
                size: inline ? "small" : undefined,
                variant: "outline",
                disabled: busy || acting || current.stale,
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
              readOnly: busy || polish.busy(),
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
    if (inline) {
      // An edit takes the comment body's place; a reply or new comment is a tinted band.
      if (editing) {
        // Thread edits are keyed thread:comment and sit under the name at 44; conversation edits at 58.
        const pl = target.includes(":") ? 44 : 58
        return ui.col({ key: "loom-inline-editor", w: "full", gap: 7, pl, pr: 16, pt: 2, pb: 9 }, [
          ...field,
          ...error,
          buttons,
        ])
      }
      return ui.col(
        { key: "loom-inline-editor", w: "full", px: 16, py: 10, gap: 7, fill: "#80808006", shrink: false },
        [rule(intent.inline === "compose" ? "bottom" : "top"), ...field, ...error, buttons],
      )
    }
    // Laid out as Desktop's dialog: a 16-point header with title and description,
    // the fields, then a right-aligned footer.
    const options = busy ? [] : intent.options?.(update) || []
    const note = typeof intent.note === "string" ? [{ text: intent.note }] : intent.note
    const description = note
      ? [ui.rich(note, { size: 12, lineHeight: 17, color: "text-muted", w: "full", wrap: true })]
      : [`${prKey(pr)} · ${pr.branch} · ${pr.headSha.slice(0, 8)} · @${pr.viewer || "unknown"}`, intent.context].map(
          (line) => ui.text(line, { size: 13, lineHeight: 20, color: "text-muted", w: "full", wrap: true }),
        )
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
        ...description,
      ]),
      ...(fields.length ? [ui.col({ w: "full", px: 16, gap: 8 }, fields)] : []),
      ui.row({ w: "full", pad: 16 }, [buttons]),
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
    if (item.pr !== pr && !busy) {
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
    editing: () => (current?.intent.inline && current.session === routed() ? current.intent.inline : ""),
  }
}
// Merge confirms with a green split button: the action, then the method caret.
/** @param {string} label @param {boolean} disabled @param {()=>void} onPress @param {UiNode[]} tools */
function mergeButton(label, disabled, onPress, tools) {
  return ui.row(
    {
      h: 30,
      radius: 6,
      align: "center",
      clip: true,
      border: "#3fb95066",
      fill: "#3fb95024",
      opacity: disabled ? 0.6 : undefined,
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
          align: "center",
          hover: "#3fb9503d",
          onPress,
        },
        [ui.text(label, { size: 13, weight: "medium", color: "status-success", noWrap: true })],
      ),
      ...(tools.length ? [ui.box({ w: 1, h: "full", fill: "#3fb95066" }, []), ...tools] : []),
    ],
  )
}
module.exports = { writeDialog }
