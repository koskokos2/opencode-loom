import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

// On Windows every console program the server starts without `windowsHide` flashes its own terminal window, and
// folder status polls start git several times a second.
const SRC = join(import.meta.dir, "../../../src")
const CALL = /\b(execFile|spawn)\(/g
// Runs macOS tools only.
const MACOS_ONLY = new Set(["quick-action.ts"])

const sources = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })

// The text from the call's opening parenthesis to its matching close.
const callText = (text: string, open: number) => {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if (text[index] === "(") depth++
    else if (text[index] === ")" && --depth === 0) return text.slice(open, index + 1)
  }
  return text.slice(open)
}

describe("child processes", () => {
  test("hide their console window on Windows", () => {
    const missing: string[] = []
    for (const path of sources(SRC)) {
      if (MACOS_ONLY.has(relative(SRC, path))) continue
      const text = readFileSync(path, "utf8")
      if (!text.includes("node:child_process")) continue
      for (const match of text.matchAll(CALL)) {
        const open = match.index + match[0].length - 1
        if (callText(text, open).includes("windowsHide: true")) continue
        const line = text.slice(0, match.index).split("\n").length
        missing.push(`${relative(SRC, path)}:${line}`)
      }
    }
    expect(missing).toEqual([])
  })
})
