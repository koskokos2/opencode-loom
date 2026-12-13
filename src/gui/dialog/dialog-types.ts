import type { DIALOG_TABS } from "../stores"

// Where the alias step was opened from: the left sidebar's +, or within the pop-up.
export type AliasSource = "sidebar" | "popup"

export type DialogTab = (typeof DIALOG_TABS)[number]
