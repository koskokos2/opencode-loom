export const IDENT_HIGHLIGHT = "wcp-ident"
export const MAX_IDENT_RANGES = 400
export const IDENT_STOPWORDS = new Set(
  "const let var function return if else for while do switch case break continue new this class extends import export from default async await try catch finally throw typeof instanceof in of void null undefined true false type interface enum public private protected static readonly def self None True False fn pub mut impl struct use mod match func package nil".split(
    " ",
  ),
)

export const IDENT_CHAR = /[\w$]/
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
