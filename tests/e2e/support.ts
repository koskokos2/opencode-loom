// The `loom` test fixture: a fresh git fixture and a freshly loaded window for every test, the plugin's own copy for
// assertions, and a read-only look at the fixture's repositories.
import { test as base, expect, type Locator } from "@playwright/test"
import type { Fixture } from "./server/fixture"

type Params = Record<string, string | number>
type HostWindow = {
  loomHost: {
    t: (key: string, params?: Params) => string
    plural: (key: string, count: number, params?: Params) => string
  }
}

export type Loom = {
  fixture: Fixture
  /** Loads the window, on `session` when given, and waits until the sidebar lists the fixture's sessions. */
  open: (session?: string) => Promise<void>
  /** The plugin's English text for `key`. */
  t: (key: string, params?: Params) => Promise<string>
  plural: (key: string, count: number, params?: Params) => Promise<string>
  /** Runs a read-only git command in one of the fixture's folders and returns its trimmed output. */
  git: (folder: keyof Fixture["folders"], ...args: string[]) => Promise<string>
  sidebar: Locator
  session: Locator
  sidePanel: Locator
  notifications: Locator
}

const titleOf = (fixture: Fixture, id: string) => fixture.sessions.find((session) => session.id === id)!.title

export const test = base.extend<{ loom: Loom }>({
  loom: async ({ page }, use) => {
    const response = await page.request.post("/__loom/reset")
    expect(response.ok()).toBe(true)
    const fixture = (await response.json()) as Fixture
    const sidebar = page.getByRole("navigation", { name: "Sidebar" })
    // Uncaught errors, and host APIs the plugin reached for that the stand-in host lacks, fail the test.
    const problems: string[] = []
    page.on("pageerror", (error) => problems.push(`page error: ${error.stack ?? error.message}`))
    page.on("console", (message) => {
      if (message.text().startsWith("[host] missing")) problems.push(message.text())
    })
    await use({
      fixture,
      open: async (session) => {
        await page.goto(session ? `/?session=${session}` : "/")
        await expect(sidebar.getByRole("button", { name: fixture.sessions[0]!.title, exact: true })).toBeVisible()
        if (session) await expect(page.getByRole("heading", { level: 1 })).toHaveText(titleOf(fixture, session))
      },
      t: (key, params) =>
        page.evaluate(([k, p]) => (window as unknown as HostWindow).loomHost.t(k, p), [key, params] as const),
      plural: (key, count, params) =>
        page.evaluate(([k, c, p]) => (window as unknown as HostWindow).loomHost.plural(k, c, p), [
          key,
          count,
          params,
        ] as const),
      git: async (folder, ...args) => {
        const reply = await page.request.post("/__loom/git", { data: { folder, args } })
        expect(reply.ok()).toBe(true)
        return ((await reply.json()) as { output: string }).output
      },
      sidebar,
      session: page.getByRole("main", { name: "Session" }),
      sidePanel: page.getByRole("complementary", { name: "Side panel" }),
      notifications: page.getByRole("region", { name: "Notifications" }),
    })
    expect(problems).toEqual([])
  },
})

/** Escapes text for use inside a regular expression. */
export const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export { expect }
