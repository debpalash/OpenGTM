import { expect, test } from "bun:test"
import { regressions } from "../e2e/clutter/policy"

const clean = {
  words: 10, shellWords: 3, longTextWords: 0, overflow: 0,
  duplicates: [], repeatedLinks: [], smallTargets: []
}

test("small copy changes and one pixel of rounding fit the budget", () => {
  expect(regressions("/search", "phone", {
    ...clean, words: 18, longTextWords: 7, overflow: 1
  })).toEqual([])
})

test("report all visible clutter regressions together", () => {
  expect(regressions("/search", "narrow", {
    ...clean, words: 19, longTextWords: 8, shellWords: 7, overflow: 2,
    duplicates: ["Filter"], repeatedLinks: ["/people"], smallTargets: ["Save (24×24)"]
  })).toEqual([
    "Repeated control “Filter”", "Multiple links to /people", "Horizontal overflow of 2px",
    "Touch targets under 32px: Save (24×24)", "Visible words 19 exceed 18",
    "Long text words 8 exceed 7", "Navigation words 7 exceed 6"
  ])
})

test("budgets follow the page and viewport and allow compact desktop controls", () => {
  const desktop = { ...clean, words: 45, shellWords: 5, smallTargets: ["Select (28×28)"] }
  expect(regressions("/people", "desktop", desktop)).toEqual([])
  expect(regressions("/people", "phone", desktop)).toHaveLength(2)
  expect(regressions("/search", "desktop", desktop)).toHaveLength(1)
})

test("do not silently pass blank pages or unbudgeted views", () => {
  expect(regressions("/people", "phone", { ...clean, words: clean.shellWords })).toHaveLength(1)
  expect(regressions("/new", "phone", clean)).toHaveLength(1)
  expect(regressions("/people", "tablet", clean)).toHaveLength(1)
})
