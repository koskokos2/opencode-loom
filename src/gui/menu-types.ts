export type MenuChoice = { label: string; run: () => void; count?: number; disabled?: boolean }
export type MenuAction = MenuChoice & { alt?: MenuChoice }
export type MenuEntry = MenuAction | "separator"
type HintLabel =
  | "hints.messages"
  | "hints.preview"
  | "hints.scope"
  | "hints.tabs"
  | "hints.tabVisibility"
  | "hints.jump"
  | "hints.move"
  | "hints.open"
  | "hints.create"
  | "hints.menu"
  | "hints.search"
  | "hints.close"
  | "hints.back"
  | "hints.review"
  | "hints.moveHere"
  | "hints.choosePr"
  | "hints.prFilter"
  | "hints.noCheckout"
  | "hints.askAlias"
export type Hint = [readonly string[], HintLabel, (readonly string[])?]
