/** Insert into the routed composer only. Browser content cannot submit prompts.
 * @param {WindowContext} ctx @param {import("./changes-embed").Binding} binding @param {unknown} message @param {()=>void} exit */
function insertQuote(ctx, binding, message, exit) {
  const { Composer, Sessions, Layout, Toast } = ctx.services
  const session = Sessions.Routed()
  if (
    session?.serverId !== "local" ||
    session.id !== binding.sessionId ||
    session.directory !== binding.directory ||
    Layout.PanelState(binding.tab, binding.sessionId) !== "visible"
  )
    return
  if (
    !message ||
    typeof message !== "object" ||
    !("text" in message) ||
    typeof message.text !== "string" ||
    !message.text.trim() ||
    !("comment" in message) ||
    typeof message.comment !== "string"
  )
    return
  if (message.text.length + message.comment.length > 128000) return Toast.Error("Select fewer lines to attach.")
  if (!Composer.Active() || Composer.Composing() || Composer.Directory() !== session.directory)
    return Toast.Error("Finish editing the current message before attaching this change.")
  exit()
  if (Sessions.Routed()?.id !== session.id) return
  if (message.comment.trim()) Composer.InsertText(`\n${message.comment.trim()}\n\n${message.text}\n`)
  else if (
    !Composer.AttachNote({ title: message.text.split("\n", 1)[0].slice(0, 120) || "Git changes", text: message.text })
  )
    return Toast.Error("Could not attach this change to the current message.")
  Composer.Focus()
}
module.exports = { insertQuote }
