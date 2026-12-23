import { expect, test } from "bun:test"
import { flatten, host, loadGui } from "../support/native-host"
import { blocks, links, githubLink, githubImage } from "../../gui/pr-markdown"

const repo = "example/demo"
test("long suggestions and malformed fences remain display data", () => {
  const large = "```suggestion\n" + "a".repeat(80000)
  const parts = blocks(large, repo, true)
  expect(parts[0].lines[0].length).toBeLessThan(64000)
  expect(parts.at(-1).source).toContain("shortened")
  const fence = "```text\n> [!CAUTION]\n@a #17\n```suggestion\nliteral"
  expect(blocks(fence, repo, true)).toEqual([{ kind: "markdown", source: fence }])
})
test("reference links target GitHub and skip code, URLs, emails and explicit links", () => {
  const input = "`#42` [#41](https://github.com/example/demo/pull/41) https://example.invalid/#1 name@example.invalid"
  expect(links(input, repo)).toBe(input)
  expect(links("@user @example/team #7 a3bd123", repo)).toBe(
    "[@user](https://github.com/user) [@example/team](https://github.com/orgs/example/teams/team) [#7](https://github.com/example/demo/issues/7) [a3bd123](https://github.com/example/demo/commit/a3bd123)",
  )
  for (const url of [
    "https://github.com.evil.invalid/x",
    "https://github.com@other.invalid/path",
    "file:///file",
    "javascript:alert(1)",
    "https://github.com/owner/a\\b",
    "https://github.com/user\n",
  ])
    expect(githubLink(url)).toBe(false)
})
test("linked attachments use separate allowlists for the image and its destination", () => {
  const asset = "https://github.com/user-attachments/assets/demo"
  const url = "https://github.com/example/demo/pull/7"
  expect(blocks(`[![review](${asset})](${url})`, repo, false)).toEqual([
    { kind: "image", label: "review", src: asset, href: url },
  ])
  for (const src of [
    "/api/foo",
    "data:image/png;base64,AA",
    "https://github.com/example/demo",
    "https://raw.githubusercontent.com.other.invalid/a",
  ])
    expect(githubImage(src)).toBe(false)
  expect(blocks("![test](https://other.invalid/path)", repo, false)[0].source).not.toContain("![")
})
test("GitHub alert, tasks and suggestion blocks are kept separate from code", () => {
  const source = "> [!NOTE]\n> #7\n\n- [x] Done\n- [ ] Later\n\n```\n- [x] @sample\n```\n```suggestion\nnew line\n```"
  const data = blocks(source, repo, true)
  expect(data[0]).toEqual({ kind: "alert", label: "note", source: "[#7](https://github.com/example/demo/issues/7)\n" })
  expect(data.slice(1, 3)).toEqual([
    { kind: "task", index: 0, checked: true, text: "Done", depth: 0 },
    { kind: "task", index: 1, checked: false, text: "Later", depth: 0 },
  ])
  expect(data[3].source).toContain("```\n- [x] @sample\n```")
  expect(data[4]).toEqual({ kind: "suggestion", lines: ["new line"], part: 1 })
  const long = blocks("x".repeat(63999) + "😀", repo, false)
  expect(long[0].source).toHaveLength(63999)
  expect(long[1].source).toContain("shortened")
})

test("checkboxes keep GitHub's numbering around alerts and quotes, and can't be ticked when the count disagrees", () => {
  const tasks = (body, suggestions = false) =>
    blocks(body, repo, suggestions).flatMap((b) => (b.kind === "task" ? [[b.text, b.index]] : []))
  expect(tasks("- [ ] First\n\n> [!NOTE]\n> - [ ] In the note\n> - [x] Also\n\n- [ ] Last")).toEqual([
    ["First", 0],
    ["Last", 3],
  ])
  expect(tasks("> > - [ ] Quoted\n\n> [!TIP]\n> > - [ ] Deeper\n\n- [ ] Last").at(-1)).toEqual(["Last", 2])
  const split = "```suggestion\nx\n```\n"
  expect(tasks(`- [ ] Before\n${split}- [ ] After`, true)).toEqual([
    ["Before", 0],
    ["After", 1],
  ])
  expect(tasks(`<!--\n${split}- [ ] Hidden\n-->\n- [ ] Real`, true).map(([, index]) => index)).toEqual([-1, -1])
})

test("a checklist item keeps the characters in names and commands, and its links open", () => {
  const { ctx, state } = host()
  const { markdownRenderer } = loadGui("pr-markdown.js")
  const { System } = ctx.services
  const markdown = markdownRenderer(
    System,
    ctx,
    () => {},
    () => {},
  )
  const link = "https://github.com/example/demo/pull/7"
  const source = `- [ ] Rename max_retry_count to *_LIMIT in \`~/.config\`\n- [ ] See [the plan](${link}) and #7\n- [x] Plain`
  const ticked = []
  const rows = markdown.description(source, repo, (index) => () => ticked.push(index))
  const nodes = rows.flatMap((row) => flatten(row.render()))
  const boxes = nodes.filter((node) => node.type === "checkbox").map((node) => node.args[0])
  const texts = nodes.filter((node) => node.type === "markdown").map((node) => node.args[0])
  expect(texts[0].source).toBe("Rename max_retry_count to *_LIMIT in `~/.config`")
  expect(texts[1].source).toBe(`See [the plan](${link}) and [#7](https://github.com/example/demo/issues/7)`)
  expect(boxes.map((box) => box.text)).toEqual(["", "", "Plain"])
  expect(boxes[0].label).toBe("Rename max_retry_count to *_LIMIT in `~/.config`")
  texts[1].onLink({ href: link })
  expect(state.external).toEqual([link])
  boxes[1].onChange()
  expect(ticked).toEqual([1])
})
