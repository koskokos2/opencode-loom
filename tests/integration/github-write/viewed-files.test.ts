import { expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery } from "../../support/fake-gh"
import { setFileViewed } from "../../support/seams"
import { call, fields, operation, usePlugin } from "./helpers"

const host = usePlugin()

test("marks a file as viewed by the pull request's node id and the file's path", async () => {
  fakeGh([{ args: ["graphql"], json: { data: { markFileAsViewed: { clientMutationId: null } } } }])
  expect(await call(host, "githubSetViewed", { prId: "PR_1", path: "src/app.ts", viewed: true })).toEqual({
    ok: true,
    output: "",
  })
  const [mark] = ghCalls()
  expect(mark.args.slice(0, 2)).toEqual(["api", "graphql"])
  expect(operation(mark)).toBe("markFileAsViewed")
  expect(graphqlQuery(mark)).toContain("pullRequestId: $id, path: $path")
  expect(fields(mark)).toEqual({ id: "PR_1", path: "src/app.ts" })
})

test("unmarks a file", async () => {
  fakeGh([{ args: ["graphql"], json: { data: {} } }])
  expect(await call(host, "githubSetViewed", { prId: "PR_1", path: "docs/read me.md", viewed: false })).toEqual({
    ok: true,
    output: "",
  })
  expect(operation(ghCalls()[0])).toBe("unmarkFileAsViewed")
  expect(fields(ghCalls()[0])).toEqual({ id: "PR_1", path: "docs/read me.md" })
})

test("refuses a missing pull request or path without calling gh", async () => {
  fakeGh([])
  expect(await setFileViewed("", "a.ts", true)).toEqual({ ok: false, output: "Missing pull request or path" })
  expect(await setFileViewed("PR_1", "", false)).toEqual({ ok: false, output: "Missing pull request or path" })
  expect(ghCalls()).toEqual([])
})

test("reports GitHub's refusal", async () => {
  fakeGh([{ args: ["graphql"], code: 1, stderr: "GraphQL: Could not resolve to a node with the global id of 'PR_9'" }])
  expect(await setFileViewed("PR_9", "a.ts", true)).toEqual({
    ok: false,
    output: "GraphQL: Could not resolve to a node with the global id of 'PR_9'",
  })
})

test("falls back to a message that fits the action when gh prints nothing", async () => {
  fakeGh([{ args: ["graphql"], code: 1 }])
  expect(await setFileViewed("PR_1", "a.ts", true)).toEqual({ ok: false, output: "Couldn't mark the file as viewed" })
  expect(await setFileViewed("PR_1", "a.ts", false)).toEqual({ ok: false, output: "Couldn't unmark the file" })
})

test("treats a reply with GraphQL errors as success when gh exits cleanly", async () => {
  fakeGh([{ args: ["graphql"], json: { data: null, errors: [{ message: "Something went wrong" }] } }])
  expect(await setFileViewed("PR_1", "a.ts", true)).toEqual({ ok: true, output: "" })
})
