import { expect, test } from "bun:test"
import { runTool } from "../../support/seams"

type Execute = Parameters<typeof runTool>[0]["execute"]
const ids = { session: "ses_test", message: "msg_test", call: "call_test" }

test("a tool that never answers is aborted and rejects once its timeout passes", async () => {
  let signal: AbortSignal | undefined
  const execute: Execute = (_input, context) => {
    signal = context.signal
    return new Promise(() => {})
  }
  await expect(runTool({ id: "slow_tool", execute }, {}, ids, 20)).rejects.toThrow("slow_tool timed out")
  expect(signal?.aborted).toBe(true)
})

test("a tool that answers in time returns its output", async () => {
  const execute: Execute = async () => ({ title: "", metadata: {}, output: '{"ok":true}' })
  expect(await runTool({ id: "quick_tool", execute }, {}, ids, 1_000)).toEqual({ ok: true })
})
