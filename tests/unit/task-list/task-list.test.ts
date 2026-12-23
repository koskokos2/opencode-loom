import { describe, expect, test } from "bun:test"
import { setTask, taskMarks } from "../../support/seams"

describe("task lists", () => {
  test("toggles items by their order in the comment", () => {
    const body = "## Checklist\r\n- [ ] I'm sure\r\n- [x] Not used\r\n* [ ] Third\r\n"
    expect(taskMarks(body)).toHaveLength(3)
    expect(setTask(body, 0, true)).toBe("## Checklist\r\n- [x] I'm sure\r\n- [x] Not used\r\n* [ ] Third\r\n")
    expect(setTask(body, 1, false)).toBe("## Checklist\r\n- [ ] I'm sure\r\n- [ ] Not used\r\n* [ ] Third\r\n")
  })

  test("inline code in three backticks doesn't hide the items after it", () => {
    expect(taskMarks("```npm i```\n- [ ] one\n- [ ] two")).toHaveLength(2)
    expect(taskMarks("```sh\n- [ ] code\n```\n- [ ] two")).toHaveLength(1)
  })

  test("finds numbered, nested and quoted items", () => {
    const body = "1. [ ] one\n   - [X] nested\n> - [ ] quoted\n2) [ ] two"
    expect(taskMarks(body)).toHaveLength(4)
    expect(setTask(body, 2, true)).toBe("1. [ ] one\n   - [X] nested\n> - [x] quoted\n2) [ ] two")
  })

  test("skips code fences, HTML comments and non-tasks", () => {
    const body = [
      "```md",
      "- [ ] in code",
      "```",
      "<!--",
      "- [ ] hidden",
      "-->",
      "- [ ]",
      "- [] not a task",
      "[ ] no marker",
      "- [ ] real",
    ].join("\n")
    expect(taskMarks(body)).toHaveLength(1)
    expect(setTask(body, 0, true)?.endsWith("- [x] real")).toBe(true)
    expect(setTask(body, 1, true)).toBeUndefined()
  })
})
