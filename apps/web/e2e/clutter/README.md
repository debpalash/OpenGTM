# Clutter gate

The frontend job runs this check against the production web build after the accessibility suite. For a local run from `apps/web` with dependencies installed, use

```sh
bunx playwright install chromium
bun run build
bun run audit:clutter
```

To inspect a failure, open `bunx playwright show-report playwright-report/clutter`. The report includes a screenshot. The test log prints the route, viewport, metrics and issues. To repeat one case, run `bun run audit:clutter --project phone -g "/search"`. Run `bun test tests/clutter-policy.test.ts` to check the thresholds without a browser.

## What fails

- More than one CSS pixel of horizontal page overflow, duplicate visible control labels or repeated in-app link destinations in the main area.
- A visible control smaller than 32 CSS pixels on either axis at either phone width. For checkboxes, the surrounding label counts as the tap target. The raw `under32` count still reports control boxes separately.
- An unreadable watch name, a hidden touch menu or a failed watch feature check without retry. A real empty list must still show its empty state.
- A blank page body or a route missing from [the baseline](policy.ts). For each view, allow the greater of eight extra words or 20% above baseline, rounded up. Longer text blocks can grow by seven words in total. Navigation has a separate ceiling of nine words on desktop and six on phones.

These budgets allow for font and timestamp variations. Counts include fixture data, selected options and placeholders in the first viewport. Longer blocks have at least five words in one text node outside a table or grid. Measurements cover Chromium in light mode with an admin fixture. They cannot tell whether a shortcut works, a label correctly activates its checkbox, or new copy is useful.

Review the screenshot at each width before changing a baseline. For intentional changes, update only affected rows in `policy.ts` and explain the change in the PR. Keep important warnings and recovery actions visible.
