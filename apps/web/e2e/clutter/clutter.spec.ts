import { expect, test } from "@playwright/test"
import { ALL_NAVIGATION } from "../../src/components/app-shell/navigation"
import { watches, workbookId } from "../a11y/fixtures/data"
import { installMocks } from "../a11y/helpers"

const routes = [
  ...ALL_NAVIGATION.map(item => item.to),
  `/workbooks/${workbookId}`,
  "/watches?create=1",
  "/watches?id=w-1",
  "/watches (healthy)",
  "/watches (empty)",
  "/watches (flags unavailable)"
]

for (const route of routes) {
  test(route, async ({ page }, info) => {
    await installMocks(page, "light")
    const healthy = route.endsWith("(healthy)")
    const watch = {
      ...watches.watches[0], kind: "company", signal_types: ["company_funded"],
      next_poll_at: new Date(Date.now() + 3600000).toISOString(),
      consecutive_failures: healthy ? 0 : 3, last_error: healthy ? null : "Source unavailable",
      state: healthy ? "active" : "degraded"
    }
    await page.route(url => url.pathname === "/api/watches", request => request.fulfill({
      json: { ...watches, watches: route.endsWith("(empty)") ? [] : [watch] }
    }))
    await page.route("**/api/watches/w-1", request => request.fulfill({ json: watch }))
    await page.route("**/api/watches/w-1/signals", request => request.fulfill({ json: { signals: [] } }))
    if (route.endsWith("(flags unavailable)")) {
      await page.route("**/api/flags", request => request.fulfill({ status: 503, json: { detail: "Unavailable" } }))
    }

    await page.goto(route.split(" ")[0])
    const main = page.locator("#main-content")
    await expect(main).toBeVisible()
    await page.waitForLoadState("networkidle")
    await page.evaluate(() => document.fonts.ready)
    const path = info.outputPath("viewport.png")
    await page.screenshot({ path, animations: "disabled" })
    await info.attach("viewport", { path })

    const metrics = await main.evaluate(async root => {
      // Compare the first viewport on equally populated pages. Include navigation,
      // exclude clipped cells, screen-reader labels and closed disclosures.
      let words = 0
      let shellWords = 0
      let longTextWords = 0
      const count = (el: Element, text: string | null | undefined) => {
        const n = text?.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu)?.length ?? 0
        words += n
        if (!root.contains(el) || el.closest(".gtm-topbar")) shellWords += n
        if (n >= 5 && !el.closest("table, [role=grid]")) longTextWords += n
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      while (walker.nextNode()) {
        const node = walker.currentNode
        const el = node.parentElement
        if (!node.textContent?.trim() || !el || el.closest(".sr-only, script, style, svg, select, [hidden]")) continue
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
        range.selectNodeContents(node)
        const shown = [...range.getClientRects()].some(r => {
          if (r.width <= 1 || r.height <= 1) return false
          const point = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return point && (el.contains(point) || point.contains(el))
        })
        if (!shown) continue
        count(el, node.textContent)
      }
      for (const el of document.querySelectorAll("select, input[placeholder], textarea[placeholder]")) {
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
        const rect = el.getBoundingClientRect()
        const point = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        if (!point || !el.contains(point)) continue
        if (el instanceof HTMLSelectElement) count(el, el.selectedOptions[0]?.label)
        else if (el.matches(":placeholder-shown")) count(el, el.getAttribute("placeholder"))
      }
      const controls = Array.from(root.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="checkbox"], [role="switch"]'
      )).filter(el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      // IntersectionObserver accounts for clipped ancestors, including scrolled grids.
      const visible = await new Promise<HTMLElement[]>(resolve => {
        if (!controls.length) return resolve([])
        const observer = new IntersectionObserver(entries => {
          observer.disconnect()
          resolve(entries.filter(e => e.intersectionRect.width > 1 && e.intersectionRect.height > 1)
            .map(e => e.target as HTMLElement))
        })
        controls.forEach(el => observer.observe(el))
      })
      const names = visible.map(el => el.ariaLabel || el.innerText.trim() || el.title).filter(Boolean)
      const duplicates = [...new Set(names.filter((name, i) => names.indexOf(name) !== i))]
      const destinations = visible.filter(el => el instanceof HTMLAnchorElement)
        .map(el => el.getAttribute("href")).filter(href => href?.startsWith("/"))
      const repeatedLinks = [...new Set(destinations.filter((href, i) => destinations.indexOf(href) !== i))]
      const grid = root.querySelector('[role="grid"]')
      return {
        words, shellWords, longTextWords,
        controls: visible.length,
        under32: visible.filter(el => {
          const r = el.getBoundingClientRect()
          return Math.min(r.width, r.height) < 32
        }).length,
        overflow: Math.max(0, root.scrollWidth - root.clientWidth, document.documentElement.scrollWidth - innerWidth),
        duplicates, repeatedLinks,
        gridTop: grid ? Math.round(grid.getBoundingClientRect().top) : null
      }
    })
    // Review prompts, not accessibility violations or pass/fail thresholds.
    const review = metrics.duplicates.map(name => `Repeated control “${name}”`)
    for (const link of metrics.repeatedLinks) review.push(`Multiple links to ${link}`)
    if (metrics.overflow) review.push(`Horizontal overflow of ${metrics.overflow}px`)
    if (route === "/watches" || healthy) {
      const target = main.getByText(watch.target, { exact: true })
      await expect(target).toBeAttached()
      const name = await target.evaluate(el => ({ width: el.clientWidth, full: el.scrollWidth }))
      if (!name.width) review.push("Watch name has no visible width")
      else if (name.width < name.full) review.push(`Watch name truncated to ${name.width}px`)
      if (info.project.use.hasTouch) {
        const actions = main.getByRole("button", { name: `Actions for ${watch.target}`, exact: true })
        await expect(actions).toHaveCount(1)
        await expect(actions).toBeInViewport()
        if (!await actions.evaluate(el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) {
          review.push("Watch menu hidden on touch")
        }
      }
    }
    if (route.endsWith("(flags unavailable)") && await main.getByText("No watches yet").isVisible()) {
      review.push("Feature check failure shown as empty list")
    }
    for (const description of review) info.annotations.push({ type: "review", description })
    console.log(info.project.name, route, JSON.stringify({ ...metrics, review }))
  })
}
