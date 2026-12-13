import { CONTEXT_LINES, type DiffLine } from "./parse"

export type Block =
  { kind: "lines"; from: number; to: number } | { kind: "gap"; id: number; from: number; to: number; scope?: string }

const SCOPE_PATTERNS = [
  /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+\S+/,
  /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl|mod)\s+\S+/,
  /^(?:async\s+)?def\s+\S+/,
  /^func\s+(?:\([^)]*\)\s+)?\S+/,
  /^(?:public|private|protected|internal|static|override|virtual|final|async|\s)*[A-Za-z_][\w$<>,\s[\]]*\s+[A-Za-z_]\w*\s*\([^;]*\)\s*(?:\{|$)/,
  /^#{1,4}\s+\S+/,
  // Class members with nothing before the name, e.g. `feeFor(entry: Entry) {`; control-flow lines are excluded separately.
  /^(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*[A-Za-z_$][\w$]*\s*\([^;]*\)\s*(?::\s*[^={;]+)?\{$/,
]

const cleanScope = (raw: string) => {
  const trimmed = raw
    .trim()
    .replace(/\s*\{\s*$/, "")
    .replace(/\s+/g, " ")
  return trimmed.length > 64 ? `${trimmed.slice(0, 61)}…` : trimmed
}

const CONTROL_FLOW = /^(?:if|else|for|while|switch|catch|return|throw|await|yield|new|case|do)\b/

// Signatures whose parameters continue on the following lines. These also match multi-line calls, so they only count
// when the matching `)` line opens a body.
const OPEN_SIGNATURE_PATTERNS = [
  /^(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*[A-Za-z_$][\w$]*\s*(?:<.*>)?\s*\($/,
  /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*(?:\s*:[^=]+)?\s*=\s*(?:async\s+)?\($/,
]
const SIGNATURE_CLOSE = /^\)[^;]*(?:\{|=>|:)$/

const declarationOf = (line: DiffLine, patterns: readonly RegExp[] = SCOPE_PATTERNS): string | undefined => {
  if (line.kind === "del") return undefined
  const trimmed = line.text.trim()
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) return undefined
  if (CONTROL_FLOW.test(trimmed)) return undefined
  // Only match top-level or shallowly indented declarations so nested callbacks don't steal the scope label.
  const indent = line.text.length - line.text.trimStart().length
  if (indent > 4) return undefined
  return patterns.some((pattern) => pattern.test(trimmed)) ? cleanScope(trimmed) : undefined
}

/** The index of the `)` line that ends a parameter list opened on line `from`, if that line opens a body. */
const signatureCloseOf = (lines: readonly DiffLine[], from: number, indent: number): number | undefined => {
  for (let j = from + 1; j < lines.length && j <= from + 40; j++) {
    const line = lines[j]
    if (line.kind === "del") continue
    const trimmed = line.text.trim()
    if (!trimmed) continue
    const lineIndent = line.text.length - line.text.trimStart().length
    if (lineIndent < indent) return undefined
    if (lineIndent === indent) return trimmed.startsWith(")") && SIGNATURE_CLOSE.test(trimmed) ? j : undefined
  }
  return undefined
}

/** A declaration and the line index it sits on; `index` is -1 when it comes from a hunk header outside the patch. */
export type ScopeRef = { text: string; index: number }

/**
 * The chain of declarations enclosing each line, outermost first. A declaration closes at the first closing bracket
 * indented no deeper than itself; lines that share a chain share the same array.
 */
export function scopesOf(lines: readonly DiffLine[]): (readonly ScopeRef[])[] {
  const out = Array.from<readonly ScopeRef[]>({ length: lines.length })
  let stack: readonly (ScopeRef & { indent: number })[] = []
  // The `)` line ending a multi-line parameter list, which continues the declaration rather than closing it.
  let signatureClose = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.headerScope) stack = [{ text: cleanScope(line.headerScope), index: -1, indent: 0 }]
    if (line.kind !== "del") {
      const indent = line.text.length - line.text.trimStart().length
      if (i === signatureClose) {
        out[i] = stack
        continue
      }
      if (/^[}\])]/.test(line.text.trimStart()) && stack.some((scope) => scope.indent >= indent)) {
        out[i] = stack
        stack = stack.filter((scope) => scope.indent < indent)
        continue
      }
      let declared = declarationOf(line)
      if (line.text.trimEnd().endsWith("(")) {
        const close = signatureCloseOf(lines, i, indent)
        if (close !== undefined) {
          declared ??= declarationOf(line, OPEN_SIGNATURE_PATTERNS)
          if (declared) signatureClose = close
        }
      }
      if (declared) stack = [...stack.filter((scope) => scope.indent < indent), { text: declared, index: i, indent }]
    }
    out[i] = stack
  }
  return out
}

/** Splits diff lines into visible runs and collapsible gaps of unchanged lines. */
export function blocksOf(lines: readonly DiffLine[], contextLines = CONTEXT_LINES): Block[] {
  const blocks: Block[] = []
  let scopes: (readonly ScopeRef[])[] | undefined
  let start = 0
  let id = 0
  // Lines the patch leaves out end a run like the file's edges do, so no gap spans them.
  const edge = (index: number) => index === 0 || index === lines.length || !!lines[index].skipped
  while (start < lines.length) {
    if (lines[start].kind !== "context") {
      let end = start + 1
      while (end < lines.length && lines[end].kind !== "context" && !lines[end].skipped) end++
      blocks.push({ kind: "lines", from: start, to: end })
      start = end
      continue
    }
    let end = start + 1
    while (end < lines.length && lines[end].kind === "context" && !lines[end].skipped) end++
    const keepBefore = edge(start) ? 0 : contextLines
    const keepAfter = edge(end) ? 0 : contextLines
    if (end - start > keepBefore + keepAfter + 1) {
      if (keepBefore) blocks.push({ kind: "lines", from: start, to: start + keepBefore })
      const gapFrom = start + keepBefore
      const gapTo = end - keepAfter
      scopes ??= scopesOf(lines)
      const scope = gapTo < lines.length ? scopes[gapTo].at(-1)?.text : undefined
      blocks.push({ kind: "gap", id: id++, from: gapFrom, to: gapTo, ...(scope ? { scope } : {}) })
      if (keepAfter) blocks.push({ kind: "lines", from: gapTo, to: end })
    } else blocks.push({ kind: "lines", from: start, to: end })
    start = end
  }
  return blocks
}
