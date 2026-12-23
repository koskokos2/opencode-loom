import type { GuiContext } from "../plugin-context"

/** The listed session on screen: a subagent's page belongs to the session above it. */
export const openRootID = (ctx: GuiContext) => {
  const shown = ctx.sessions.current()
  return shown?.server.data.session.root(shown.id)
}
