import { createRequire } from "node:module"
import type { Page } from "@playwright/test"

const script: string = createRequire(import.meta.url)("../../gui/generated/changes-page.js")

export type Tab = { sessionId: string; directory: string; tab: string }
type Reply = Record<string, unknown>
type Request = { id: number; sessionId: string; method: string; input: Reply }

/** The packaged Desktop page with a stand-in host that can bind it to one tab after another. */
export async function openHost(page: Page, options: { files?: number; total?: number; view?: Reply } = {}) {
  await page.addScriptTag({ content: script })
  await page.evaluate(({ files: count = 1, total = count, view }) => {
    let scope = 0
    let seq = 0
    const requests: Request[] = []
    const toasts: Reply[] = []
    const send = (packet: object) =>
      window.dispatchEvent(new CustomEvent("opencode:message", { detail: { v: 1, scope, ...packet } }))
    const deliver = (value: object) =>
      send({ kind: "part", seq: ++seq, part: 0, last: true, text: JSON.stringify(value) })
    const files = Array.from({ length: count }, (_, i) => ({
      path: `src/file-${i}.ts`,
      unstaged: "M",
      stagedAdded: 0,
      stagedDeleted: 0,
      unstagedAdded: 1,
      unstagedDeleted: 1,
      binary: false,
    }))
    const host = {
      requests,
      toasts,
      files,
      version: "v1",
      /** Methods answered with this instead, methods left unanswered, and methods that fail. */
      answers: {} as Reply,
      held: [] as string[],
      failing: [] as string[],
      reply: (request: Request, value: unknown) =>
        deliver({ kind: "result", sessionId: request.sessionId, id: request.id, value }),
      /** The files changed: the page is told and lists them again. */
      changed(version: string) {
        host.version = version
        deliver({ kind: "changed" })
      },
      patch: "@@ -1,3 +1,3 @@\n one\n-before\n+after\n three\n",
      deliver,
      unbind: () => send({ kind: "unbind" }),
      bind(tab: Tab) {
        scope++
        seq = 0
        send({ kind: "bind", ...tab })
        deliver({
          kind: "render",
          initial: {
            theme: { dark: false, sans: "Arial", mono: "monospace", colors: {} },
            platform: "darwin",
            headSha: "a".repeat(40),
            review: { id: "PR_7", headSha: "a".repeat(40) },
            spots: [],
            view,
            prefs: {
              layout: "unified",
              wrap: false,
              ignoreWhitespace: false,
              lines: 3,
              files: true,
              width: 260,
              list: true,
              dock: true,
              image: "side",
            },
          },
        })
      },
    }
    Object.assign(window, {
      host,
      opencode: {
        postMessage(frame: { kind: string; seq: number; text: string; scope: number }) {
          if (frame.kind !== "part") return
          const current = scope
          queueMicrotask(() => {
            if (current !== scope) return
            send({ kind: "ack", seq: frame.seq, part: 0 })
            const request = JSON.parse(frame.text)
            if (request.kind === "toast") toasts.push(request)
            if (request.kind !== "read") return
            const { id, sessionId, method, input } = request
            requests.push({ id, sessionId, method, input })
            if (host.held.includes(method)) return
            if (host.failing.includes(method)) return deliver({ kind: "result", sessionId, id, error: "Timed out" })
            const replies: Reply = {
              gitChanges:
                input.since === host.version
                  ? { branch: "main", files: [], total, version: host.version, unchanged: true }
                  : { branch: "main", files: host.files, total, truncated: total > count, version: host.version },
              gitFileDiff: { patch: host.patch, binary: false, tooLarge: false },
              gitCommits: { commits: [] },
              lastTurn: [],
              githubPrFiles: {
                ok: true,
                output: "",
                headSha: "a".repeat(40),
                files: [{ path: "src/file-0.ts", status: "M", added: 1, deleted: 1, patch: host.patch }],
                truncated: false,
              },
              githubViewedFiles: { ok: true, output: "", files: {} },
              gitApplyPatch: { ok: true, output: "" },
              attachQuote: true,
              ...host.answers,
            }
            if (method in replies) host.reply(request, replies[method])
          })
        },
      },
    })
  }, options)
}
type Host = {
  requests: Request[]
  toasts: Reply[]
  files: Reply[]
  version: string
  answers: Reply
  held: string[]
  failing: string[]
  reply: (request: Request, value: unknown) => void
  changed: (version: string) => void
  patch: string
  bind: (tab: Tab) => void
  unbind: () => void
  deliver: (value: object) => void
}
export const run = <T>(page: Page, fn: (host: Host, arg: T) => void, arg: T) =>
  page.evaluate(
    ([source, value]) => {
      const { host } = window as unknown as { host: Host }
      return new Function("host", "arg", `return (${source})(host, arg)`)(host, value)
    },
    [fn.toString(), arg] as const,
  )
