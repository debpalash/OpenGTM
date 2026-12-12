# OpenGTM UI and clutter audit

12 December 2026 · Web app · Chromium · Baseline `97e781a3`

## Follow-up after PR #242

The [first-visit screen](screens/first-visit.png) offers the sample workbook and CSV import together. A fresh Chromium session using the Go API and PostgreSQL 19 reached the first visible sample company in 2.53 seconds, including scripted admin setup. This measures automated navigation. It does not estimate how quickly someone can find a qualified prospect.

The [local scale check](../../../apps/web/e2e/real/README.md#local-scale-check) seeded 100,001 legacy leads and a 50,000-row workbook. Search previously filtered only the top 500 loaded leads. The new search found the lowest-ranked lead, and its downloaded CSV contained only that lead. The workbook test found the last row.

| Action | Elapsed time in one local run |
| --- | ---: |
| Open leads and show the first company | 960 ms |
| Search for the lowest-ranked lead | 350 ms |
| Open the workbook and show the first row | 937 ms |
| Find row 50,000 | 586 ms |

The complete browser journey recorded 1,033 successful API and authentication responses. Timings include rendering and search debounce. The fixture loads snapshots directly, so these results cover reads, not bulk import throughput or concurrent use. A separate live GLEIF lookup returned legal entity fields for a public company. SMTP delivery used a local TLS inbox.

Mobile testing covered 21 screens in both themes at 320 and 390 px. All 844 visible controls measured at least 32 CSS pixels on each axis. A [touch test](../../../apps/web/e2e/a11y/touch-targets.spec.ts) checks that tapping the edge of the first workbook checkbox selects just that row. These checks used emulated touch in Chromium. Physical phones remain untested.

The [clutter gate](../../../apps/web/e2e/clutter/README.md) now fails the frontend CI job for overflow, repeated controls, undersized mobile targets, excess copy or broken watch states. This supersedes the advisory checks in the original audit below.

## Simplification pass

The earlier checks caught layout problems but missed screens with too many competing controls. This pass compared the same 20 pages before and after simplifying their first view.

| First viewport | Desktop, 1440 px | Phone, 390 px | Narrow, 320 px |
| --- | ---: | ---: | ---: |
| All visible words, including sample data | 1,215 → 453 (−63%) | 611 → 355 (−42%) | 574 → 333 (−42%) |
| Words in longer text blocks | 120 → 16 (−87%) | 104 → 16 (−85%) | 104 → 16 (−85%) |
| Control boxes under 32 px on either axis in the main area | 87 → 62 | 30 → 18 | 30 → 17 |

Desktop navigation and toolbar text fell from 524 to 86 words across the 20 pages. The rail opens a labeled menu per area. The sidebar toggle restores full labels and remembers that choice. Phones show the workspace name or a page title above the content. The workspace name adds a few words on small screens.

The 80% target was reached for longer text blocks. The reduction in total words was smaller. Record values, permission warnings, primary actions and error recovery still need to be legible. The [clutter watcher](../../../apps/web/e2e/clutter/clutter.spec.ts) counts visible text nodes, selected options and placeholders, using the center of a text rectangle as a visibility check. Longer blocks contain at least five words in one text node outside a table or grid. This proxy can include customer data and miss split sentences. The counts exclude SVG chart labels and can vary with clipping and time-dependent strings. They measure the first viewport with fixed fixtures, not total copy or cognitive load.

| Screen | Before | After |
| --- | --- | --- |
| Signals | [Dashboard before feed](screens/prior-signals-desktop.png) | [Feed first, expandable trends and descriptions](screens/quiet-signals-desktop.png) |
| Overview | [Competing sections](screens/prior-overview-desktop.png) | [Recent work and setup](screens/quiet-overview-desktop.png) |
| Campaigns | [Full-width form](screens/prior-campaigns-desktop.png) | [Focused draft form](screens/quiet-campaigns-desktop.png) |
| Tasks | [Always-visible form](screens/prior-agents-phone.png) | [New task and status picker](screens/quiet-agents-phone.png) |
| Workbooks | [Stacked controls](screens/prior-workbooks-phone.png) | [Compact list](screens/quiet-workbooks-phone.png) |
| Settings | [Tab strip](screens/prior-settings-phone.png) | [Section picker](screens/quiet-settings-phone.png) |

<details>
<summary>Visible words by route</summary>

| Route | 1440 × 1000 | 390 × 844 | 320 × 720 |
| --- | ---: | ---: | ---: |
| /overview | 92 → 42 | 67 → 41 | 50 → 40 |
| /chat | 44 → 13 | 23 → 12 | 23 → 12 |
| /search | 36 → 11 | 10 → 10 | 10 → 10 |
| /sources | 55 → 11 | 29 → 10 | 29 → 10 |
| /signals | 90 → 25 | 33 → 22 | 33 → 22 |
| /watches | 33 → 9 | 7 → 8 | 7 → 8 |
| /companies | 61 → 28 | 26 → 18 | 25 → 17 |
| /people | 90 → 45 | 30 → 19 | 30 → 15 |
| /audiences | 38 → 12 | 12 → 11 | 12 → 11 |
| /leads | 77 → 31 | 40 → 21 | 37 → 18 |
| /workbooks | 69 → 27 | 32 → 13 | 28 → 13 |
| /templates | 40 → 12 | 16 → 9 | 16 → 9 |
| /agents | 75 → 39 | 51 → 27 | 51 → 27 |
| /outreach | 44 → 13 | 20 → 12 | 20 → 12 |
| /campaigns | 65 → 24 | 41 → 23 | 41 → 23 |
| /automations | 40 → 10 | 16 → 9 | 16 → 9 |
| /analytics | 113 → 43 | 76 → 42 | 64 → 29 |
| /settings | 43 → 18 | 16 → 10 | 16 → 10 |
| /agency | 46 → 11 | 23 → 10 | 23 → 10 |
| /notifications | 64 → 29 | 43 → 28 | 43 → 28 |

</details>

### Real workflow checks

The [first-run journey](../../../apps/web/e2e/real/README.md) used Chromium, the production web bundle served through Vite preview, the Go API and a fresh PostgreSQL 19 cluster. It covered all 20 destinations and a sample workbook in both desktop themes and at 390 px in light mode. The final run recorded 1,000 successful API and auth responses. No failed workflow steps, uncaught browser errors or page overflows were recorded.

The journey created an admin, loaded [25 sample companies](screens/real-companies-light.png), created and [paused a watch on mobile](screens/real-watch-paused-phone-light.png), added a company, created a filtered audience, canceled webhook setup, [created a workbook from a template](screens/real-action-template-workbook-light.png), saved a setting and reloaded it, navigated by keyboard, and imported five CSV rows. It verified all five records in search. The [source catalog](screens/real-sources-dark.png) was populated by the local API. External enrichment, email delivery and live provider polling were excluded. The database was disposable. Mobile widths were emulated in Chromium.

The first baseline run recorded a failed template action while reporting a passing suite. The journey now opens the template disclosure before use and fails on unsuccessful steps or page overflow. The web suite passed 353 unit tests, 124 browser checks and all 78 clutter captures with zero review annotations. The native web bundle passed 43 checks in the initial run. The remaining phone test now opens the new-task form before measuring it and passed on rerun.

## Earlier follow-up verification

All 78 captures completed after the fixes. The watcher flagged 19 captures in the original run and zero in the follow-up. Its checks cover specific layout and state problems. They cannot establish complete accessibility or usability.

| Area | Verified change |
| --- | --- |
| Watches | [Company names and menus stay visible](screens/fixed-watches-phone.png). [Failed flag checks offer retry](screens/fixed-watches-flags-unavailable-phone.png). Optional fields start collapsed. |
| Workbook | [The grid starts at 193 px](screens/fixed-workbooks-wb-1-narrow.png), down from 337 px at 320 × 720 and 289 px at 390 × 844. Desktop remains at 121 px. |
| Tasks and records | [Task names wrap](screens/fixed-agents-narrow.png), [scope has its own row](screens/fixed-companies-phone.png), and [legacy filters fit](screens/fixed-leads-phone.png). |
| Signals and analytics | [The first signal is visible above the fold](screens/fixed-signals-phone.png). [Quick chat sits in the phone header](screens/fixed-analytics-phone.png), leaving spend visible. |
| Actions and headings | [Overview shows one import action](screens/fixed-overview-phone.png). Watches, Automations and Outreach show one create action when empty. Tasks, Search and Watches use first-level headings. |

[Mobile regression tests](../../../apps/web/e2e/a11y/mobile-layout.spec.ts) exercise flag recovery, form validation, feed visibility, toolbar access, record filters and pagination. With mocked cursor responses, both watch 101 and signal 51 were reachable after a failed request and retry, with earlier rows preserved. The [README demos](../../../README.md) use the updated web app with synthetic data.

## Extended review

The second pass covered data loss, recovery, keyboard access and the boundaries between workspaces. The web build succeeded. All 353 unit tests and 116 Chromium checks passed. The clutter watcher completed 78 captures with no review annotations. The browser runs used mocked services.

| Workflow | Change | Regression coverage |
| --- | --- | --- |
| Task cleanup | Clearing tasks with no qualified results keeps any stored leads. Bulk actions report how many removals the server confirmed. | [Task and signal failures](../../../apps/web/e2e/a11y/feedback.spec.ts) |
| Signals | Failed scans and read updates give actionable feedback. Paging preserves earlier results and uses an offset if a timestamp is missing. | [Pagination and mobile trend controls](../../../apps/web/e2e/a11y/feedback.spec.ts) |
| Company monitoring | A change of workspace or filter stops the batch. Confirmed watches leave the selection after partial failure. | [Record scope and imports](../../../apps/web/e2e/a11y/record-scope.spec.ts) |
| Outreach | Failed storage writes preserve older drafts. Finishing a save checks for newer edits from other tabs before clearing the local copy. | [Draft storage](../../../apps/web/tests/outreach-drafts.test.ts) and [offline editing](../../../apps/web/e2e/a11y/offline-drafts.spec.ts) |
| Workbook | Exports retain their scope. Changing views clears stale selections. The cost control opens Budget and includes reserved spend. | [Selection, keyboard and budget checks](../../../apps/web/e2e/a11y/workbook-scope.spec.ts) |
| Watches | Closing a delete dialog keeps the list open. A queued poll refreshes results without starting another poll. | [Watch interactions](../../../apps/web/e2e/a11y/watches.spec.ts) |
| Navigation | Shortcuts respect text editors and dialogs. The keyboard can leave the workbook grid. | [Keyboard interactions](../../../apps/web/e2e/a11y/keyboard.spec.ts) |

Additional checks covered login and setup, phone pairing, providers, templates, audiences, destination history, sources, automations, notifications, lead details, workspace management and analytics. The touch audit now requires a single labeled watch menu in the viewport on both phone sizes.

## Original audit

**Fix the Watches list first.** On a phone, the failure count pushes the company name completely out of the row. Users lose the one piece of information they need to investigate a failure. The same pattern affects task names and record filters. Give the name or current selection its own space before adding status details.

The [desktop overview](screens/overview-desktop.png) already groups navigation into six task areas alongside Overview and Assistant. Keep that structure, the pinned workbook identity column and the visible run review action. Focus the next changes on the information each screen needs to show first.

## High priority

### 1. Users cannot identify a failing watch on a phone

| At 390 × 844 | Healthy | Three failed polls |
| --- | --- | --- |
| Space for Northwind Logistics | 33 px | 0 px |
| Initial display | [“Nor…”](screens/watches-healthy-phone.png) | [No name](screens/watches-phone.png) |

At 320 × 720 both names measure 0 px. The row still opens details, but users must open it to learn what they are acting on. The menu also starts invisible on touch. [WatchRow](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/watches.tsx#L280) lets only the name give up all its space while status, kind, interval, next poll and error count compete for one line.

Put the target and a visible action menu on line one. Wrap health and schedule underneath. Keep failure details available without hover. Test two similar company names side by side in the list at both phone widths. Users should be able to tell them apart and open the right menu before entering details.

### 2. A failed feature check looks exactly like an empty workspace

Return HTTP 503 for `/api/flags` and open `/watches`. The [error capture](screens/watches-flags-unavailable-phone.png) and [genuinely empty list](screens/watches-empty-phone.png) produced byte-identical PNGs. Both offer two **New Watch** buttons. Someone checking an existing watch could easily start recreating it.

[WatchesPage](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/watches.tsx#L144) waits for successful flags to enable the list query. [WatchListView](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/watches.tsx#L218) treats absent data as an empty array. Handle pending and failed flags before rendering the list or builder. Show retry on failure and reserve the empty state for a successful zero-row response. Verify slow, failed, disabled and empty responses separately.

### 3. Older watches and signals have no next page

Source review found that [the list](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/watches.tsx#L145) and [detail feed](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/watches.tsx#L665) request one page and ignore `has_more` and `next_cursor`. The Go API defaults to [100 watches](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/backend-go/internal/api/watchescrud.go#L446) and [50 signals](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/backend-go/internal/api/watchespoll.go#L86). This needs a populated workspace test.

Offer **Load more** when the server returns a cursor. Verify that watch 101 and signal 51 can be reached, retry preserves earlier rows, and the last page removes the control.

## Medium priority

| Screen and evidence | User impact | Change and acceptance check |
| --- | --- | --- |
| [Tasks at 320 px](screens/agents-narrow.png) · [row layout](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/agents.tsx#L209) | The three task names appear as single initials beside counts, duration and time. The old running fixture also exposes an unbounded minute count. | Put the query first, move timing below it and use hours or days for long runs. Verify two tasks with the same first word are distinguishable. |
| [Companies](screens/companies-phone.png) and [People](screens/people-phone.png) · [toolbar](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/records.tsx#L404) | The active filter reads “All c” or “All p” at 390 px. Users cannot reliably check scope before selecting records. | Give search its own line and let the filter use the available width. Check the full default and “High & potential fit” selections at both widths. |
| [Legacy data](screens/leads-phone.png) · [first toolbar](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/leads.tsx#L417) | The collection field is a blank sliver. The city filter crosses the right edge and the tier filter is out of view. | Put collection on a separate row and group filters behind a button with an active count. Verify every filter can be reached without horizontal scrolling outside the table. |
| [Workbook editor](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/workbook-editor.tsx#L1503) | The grid begins at [121 of 1000 px](screens/workbooks-wb-1-desktop.png) on desktop, [289 of 844 px](screens/workbooks-wb-1-phone.png) on a phone and [337 of 720 px](screens/workbooks-wb-1-narrow.png) on a narrow phone. Almost half the narrow screen precedes the grid. | Retain the view, search, cost and **Review run**. Group file actions and history under **More** on phones. Aim to show the grid header within the first third of the viewport while keeping all actions reachable. |
| [Signals](screens/signals-phone.png) · [page order](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/signals.tsx#L166) | Four stacked metrics and charts fill the first screen. **Mark all read** appears before the unread count or any signal. | Lead with unread count, filter and feed. Collapse trend charts on phones. Verify the first signal appears before scrolling when the feed has data. |
| [Analytics](screens/analytics-phone.png) · [chat launcher](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/components/quick-chat/quick-chat.css#L1) | The floating chat button covers the first provider’s spend in the initial viewport. | Reserve room for the launcher or move it into the mobile header. Verify provider amounts remain readable at rest and at the end of the page. |

## Smaller changes

- **Remove duplicate paths to the same action.** [Overview](screens/overview-phone.png) shows Import and Import a CSV, both linking to `/companies?import=1`. Keep the guided action while that step is visible, then restore the header shortcut. Distinguish the sample workbook from a separate demo workspace. Empty [Automations](screens/automations-phone.png), [Watches](screens/watches-empty-phone.png) and [Outreach](screens/outreach-phone.png) each show two create actions. Use one in the empty state and move it to the header once items exist.
- **Use consistent page titles.** The existing accessibility suite reported a missing first-level heading on [Tasks](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/agents.tsx#L291), [Search](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/search.tsx#L47) and [Watches](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/watches.tsx#L198). Use one descriptive h1 per view and preserve the visual size. Standardize “Watches”, “Intent Watches” and “Signal watches” across the sidebar, heading and settings.
- **Make watch setup easier to scan.** [The builder](https://github.com/debpalash/OpenGTM/blob/97e781a38ad2ead8e4bc046f10a03ed5cd48f7a9/apps/web/src/pages/watches.tsx#L473) exposes a numeric lead ID and webhook configuration on first use. Put optional linking and forwarding in a disclosure. Keep any configured values and validation errors visible.

## Evidence and reruns

The original production build succeeded. The accessibility spec passed 56 tests with an empty serious/critical baseline. The separate clutter watcher captured 26 views at three sizes, covering all 20 navigation destinations, the workbook editor and five additional watch states. Each of the 78 captures completed. At that point the annotations were advisory.

From `apps/web`, with dependencies and Playwright Chromium installed, run the following commands in order.

```sh
bun run build
bun test tests
bunx playwright test
bun run audit:clutter
bunx playwright show-report playwright-report/clutter
```

The [watcher](../../../apps/web/e2e/clutter/clutter.spec.ts) runs locally and in CI against the built app with mocked requests. It records screenshots, repeated labels and links, visible controls, controls under 32 CSS pixels on either axis, page overflow and grid position. It also checks watch name width, touch menu visibility and the feature error state. Review the screenshots alongside the measurements. Repeated row controls can be intentional. Small control boxes can have larger hit areas. Root overflow was zero even on screens where nested content disappeared.

The captures use light mode, an admin fixture, small synthetic datasets and emulated touch. The separate accessibility spec covers both themes on selected routes. No live accounts, native shells, physical devices or timed user sessions were tested. Fixture ages and counts do not represent production data. The initial pagination finding came from code inspection. The follow-up above covers the fixes and browser tests.
