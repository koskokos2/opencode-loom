import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createLinearAccount } from "../../../src/gui/linear/linear-account"
import { createLinearSettings } from "../../../src/gui/settings/linear-settings"
import { click, context, settle, show, ui as controls } from "./support"

const ui = {
  ...controls,
  Button: (props) => (
    <button aria-busy={!!props.busy} onClick={() => props.onClick()}>
      {props.children}
    </button>
  ),
  SettingsRow: (props) => (
    <section>
      <p>{props.description}</p>
      {props.children}
    </section>
  ),
}

test("a failed check of the Linear connection says so and can be retried", async () => {
  const checks = []
  const ctx = context({ ui })
  const rpc = { linearAuth: () => new Promise((resolve, reject) => checks.push({ resolve, reject })) }
  const LinearAccountRow = createRoot(() => {
    const account = createLinearAccount({
      ...{ ctx, ui, gitRpc: () => rpc, prFilter: () => "mine", prs: () => undefined },
      ...{ prsHaveRequested: () => false, setSprintTriedAt() {} },
      stores: { sprintPrs: { value: { shown: true } }, sprintTeams: { value: { hidden: [] } } },
    })
    return createLinearSettings({ ctx, ui, ...account }).LinearAccountRow
  })
  const close = show(() => <LinearAccountRow />)
  const text = () => document.querySelector("p").textContent
  const button = () => document.querySelector("button")
  expect(text()).toBe("settings.linearAuthLoading")
  checks[0].reject(new Error("Disconnected"))
  await settle()
  expect(text()).toBe("settings.linearAuthFailed")
  expect(button().textContent).toBe("retry")

  click(button())
  expect(button().getAttribute("aria-busy")).toBe("true")
  checks[1].resolve({ status: "needs_auth", server: "linear", canSignIn: true })
  await settle()
  expect(text()).toBe("settings.linearAuth.needsAuth")
  expect(button().textContent).toBe("linear.signIn")
  expect(checks).toHaveLength(2)
  close()
})
