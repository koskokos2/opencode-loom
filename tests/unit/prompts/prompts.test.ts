import { describe, expect, test } from "bun:test"
import { DEFAULT_COMMIT_INSTRUCTIONS, EDITABLE_PROMPTS, fillPrompt } from "../../support/seams"

describe("fillPrompt", () => {
  test("fills named placeholders, allowing spaces inside the braces", () => {
    expect(fillPrompt("Fix {{count}} checks on {{ branch }}.", { count: 2, branch: "feat/refunds" })).toBe(
      "Fix 2 checks on feat/refunds.",
    )
  })

  test("leaves unknown placeholders as written", () => {
    expect(fillPrompt("Rebase {{branch}} onto {{base}}", { branch: "topic" })).toBe("Rebase topic onto {{base}}")
    expect(fillPrompt("Keep {{this}}")).toBe("Keep {{this}}")
  })

  test("fills every occurrence and leaves other braces alone", () => {
    expect(fillPrompt("{{a}}-{{a}} {a} {{ a-b }}", { a: "x" })).toBe("x-x {a} {{ a-b }}")
  })
})

describe("editable prompts", () => {
  test("each prompt has a unique key and a known group", () => {
    const keys = EDITABLE_PROMPTS.map((prompt) => prompt.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(new Set(EDITABLE_PROMPTS.map((prompt) => prompt.group))).toEqual(new Set(["changes", "pr", "git"]))
  })

  test("the default commit instructions ask for the message alone", () => {
    expect(DEFAULT_COMMIT_INSTRUCTIONS.split("\n")[0]).toBe("Write a git commit message for the changes below.")
    expect(DEFAULT_COMMIT_INSTRUCTIONS).toContain("reply with the message alone")
  })
})
