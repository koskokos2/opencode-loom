import { GIT_STATUS_PRIORITY } from "../rpc/git-types"

export const GIT_FOLDER_PRIORITY = {
  current: GIT_STATUS_PRIORITY.current,
  running: GIT_STATUS_PRIORITY.active,
  recent: GIT_STATUS_PRIORITY.active,
  idle: GIT_STATUS_PRIORITY.idle,
} as const
export type GitFolderActivity = keyof typeof GIT_FOLDER_PRIORITY

export const GIT_FETCH_TICK_MS = 30_000

export const GIT_DEBOUNCE_MS = 1_000
