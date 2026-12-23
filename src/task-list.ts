// A GFM task item: a list marker, optionally inside block quotes, then `[ ]`, `[x]` or `[X]` and the item's text.
const TASK_LINE = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\][ \t]+\S)/
const FENCE = /^(?:[ \t]*>)*[ \t]{0,3}(`{3,}(?!.*`)|~{3,})/

/**
 * Where each task item's box sits in `markdown`, in document order: the offset of the space or `x` between the
 * brackets. Items in fenced code and HTML comments are skipped, since they don't render as checkboxes. Rarer
 * constructs can still disagree with the renderer, so callers compare the count with the boxes actually shown.
 */
export function taskMarks(markdown: string): number[] {
  const marks: number[] = []
  let fence: string | undefined
  let inComment = false
  let offset = 0
  for (const line of markdown.split("\n")) {
    const start = offset
    offset += line.length + 1
    if (inComment) {
      if (line.includes("-->")) inComment = false
      continue
    }
    const opened = FENCE.exec(line)?.[1]
    if (fence) {
      if (opened && opened[0] === fence[0] && opened.length >= fence.length) fence = undefined
      continue
    }
    if (opened) {
      fence = opened
      continue
    }
    const commentAt = line.indexOf("<!--")
    if (commentAt >= 0 && !line.includes("-->", commentAt + 4)) inComment = true
    const task = TASK_LINE.exec(line)
    if (task) marks.push(start + task[1].length)
  }
  return marks
}

/** `markdown` with its `index`th task item checked or cleared; undefined when there's no such item. */
export function setTask(markdown: string, index: number, checked: boolean): string | undefined {
  const at = Number.isInteger(index) && index >= 0 ? taskMarks(markdown).at(index) : undefined
  if (at === undefined) return undefined
  return markdown.slice(0, at) + (checked ? "x" : " ") + markdown.slice(at + 1)
}
