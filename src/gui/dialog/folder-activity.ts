import { relativeTime } from "../format"
import type { GuiContext } from "../plugin-context"

type Activity = { count: number; latest: number }

/** A folder's sessions for a tooltip: how many, and when the latest was active. */
export const activityTitle = (ctx: GuiContext, activity: Activity | undefined, now: number) =>
  activity
    ? ctx.plural("dialog.folderSessions", activity.count, { time: relativeTime(activity.latest, now) })
    : ctx.t("dialog.noSessionsYet")

/** The same, short enough for the row: `3 · 2h`, or `—` without sessions. */
export const activityMeta = (activity: Activity | undefined, now: number) =>
  activity ? `${activity.count} · ${relativeTime(activity.latest, now)}` : "—"
