import { expect, test } from "./support"

test("an agent prompt edit survives Escape until it is saved or cancelled", async ({ page, loom }) => {
  await loom.open()
  await page.getByRole("button", { name: "Commands", exact: true }).click()
  await page.getByRole("menuitem", { name: await loom.t("command.hidden"), exact: true }).click()
  const row = page.locator(".host-settings-row").filter({ hasText: await loom.t("prompts.name.explain") })
  const edit = row.getByRole("button", { name: await loom.t("prompts.edit"), exact: true })
  const dialog = page.getByRole("dialog", {
    name: await loom.t("prompts.editTitle", { name: await loom.t("prompts.name.explain") }),
  })
  const text = dialog.getByRole("textbox")
  const note = dialog.getByText(await loom.t("prompts.restored"))

  await edit.click()
  const original = await text.inputValue()
  await expect(note).toBeHidden()
  await text.fill("Explain it to a newcomer")
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()

  await edit.click()
  await expect(text).toHaveValue("Explain it to a newcomer")
  await expect(note).toBeVisible()
  await dialog.getByRole("button", { name: await loom.t("prompts.cancel"), exact: true }).click()

  await edit.click()
  await expect(text).toHaveValue(original)
  await expect(note).toBeHidden()
})
