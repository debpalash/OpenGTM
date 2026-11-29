import { expect, test } from "@playwright/test"
import { installMocks } from "./helpers"

test("quick chat preserves the page, draft and focus on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await installMocks(page, "dark")
  await page.goto("/companies?filter=qualified")
  const launcher = page.getByRole("button", { name: "Open quick chat" })
  await launcher.click()
  const panel = page.getByRole("dialog", { name: "Quick chat" })
  const input = panel.getByRole("textbox", { name: "Message OpenGTM" })
  await expect(input).toBeFocused()
  await input.fill("/research")
  await expect(panel.getByRole("listbox")).toBeVisible()
  await input.press("Escape")
  await expect(panel.getByRole("listbox")).toBeHidden()
  await expect(panel).toBeVisible()
  await input.fill("Follow up")
  const bounds = await panel.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  await input.press("Escape")
  await expect(launcher).toBeFocused()
  await expect(page).toHaveURL(/\/companies\?filter=qualified$/)
  await page.keyboard.press("Control+Shift+Space")
  await expect(input).toHaveValue("Follow up")
  await expect(input).toBeFocused()
})

test("compact and full views share the streamed conversation and next draft", async ({ page }) => {
  await installMocks(page, "light")
  const sent: { messages: { role: string; content: string }[]; conversation_id: string | null }[] = []
  await page.route("**/api/copilotkit", async route => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({
      contentType: "text/event-stream",
      body: 'data: {"conversation_id":"qa-thread"}\n\ndata: {"content":"Ready for outreach."}\n\ndata: [DONE]\n\n',
    })
  })
  await page.route("**/api/copilotkit/conversations/qa-thread", route => route.fulfill({
    json: { conversation: { id: "qa-thread", title: "Research" }, messages: [
      { id: "one", role: "user", content: "Check this account", tool_data: null },
      { id: "two", role: "assistant", content: "Ready for outreach.", tool_data: null },
    ] },
  }))
  await page.goto("/workbooks")
  await expect(page.getByRole("button", { name: "Open quick chat" })).toBeVisible()
  await page.keyboard.press("Control+Shift+Space")
  const panel = page.getByRole("dialog", { name: "Quick chat" })
  const composer = page.getByRole("textbox", { name: "Message OpenGTM" })
  await composer.fill("Check this account")
  await composer.press("Enter")
  await expect(panel.getByText("Ready for outreach.", { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/workbooks$/)
  expect(sent).toEqual([{ conversation_id: null, messages: [{ role: "user", content: "Check this account" }] }])
  await composer.fill("What about hiring?")
  await panel.getByRole("button", { name: "Open full assistant" }).click()
  await expect(page).toHaveURL(/\/chat\?id=qa-thread$/)
  await expect(composer).toHaveValue("What about hiring?")
  await expect(page.getByRole("log", { name: "Conversation" })).toContainText("Ready for outreach.")
  await page.keyboard.press("Control+Shift+Space")
  await expect(composer).toBeFocused()
  await page.goBack()
  await page.getByRole("button", { name: "Open quick chat" }).click()
  await expect(composer).toHaveValue("What about hiring?")
  await composer.press("Enter")
  await expect.poll(() => sent[1]?.conversation_id).toBe("qa-thread")
})
