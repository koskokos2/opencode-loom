// A one-line preview for collapsed comments and threads: the first line with text, without Markdown markers.
export const firstLine = (body: string) =>
  (
    body
      .replace(/<!--[\s\S]*?-->/g, "")
      .split("\n")
      .map((line) =>
        line
          .replace(/<[^>]*>/g, "")
          .replace(/^\s*(?:>+|#+|[-*+]|\d+\.)\s*/, "")
          .replace(/[*_`~]/g, "")
          .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
          .trim(),
      )
      .find((line) => line.length > 0 && !/^\[!\w+\]$/.test(line)) ?? ""
  ).slice(0, 200)
