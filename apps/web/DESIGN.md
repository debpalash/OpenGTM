# Web UI rules

One frame, flat sections, few words. `src/pages/overview.tsx` is the reference page.

## Frame

- The top bar is the only header. Every page renders `<PageHeader title back? meta? actions? />`; inside the
  app it fills the top bar. No second heading row, no description under a title, no eyebrow.
- `actions` holds at most one primary button (last) and one or two quiet ones. Everything else goes in a
  "More" (`MoreHorizontal`) menu.
- The body is `<PageContent>`: `reading` for lists and forms, `wide` for dashboards, `full` for tables and
  canvases. Never set page widths, page backgrounds or page gutters in a feature stylesheet.
- Table pages: `.workbench-toolbar` holds search, filter and view controls only. Create and import live in the
  header.

## Surfaces

- The page is one sheet. Sections sit flat on it, separated by space and a `SectionHeading`.
- No cards around sections, no card inside a card, no shadow on page content, no divider lines.
- `--gtm-tile` is for a single callout that must stand out. `--gtm-well` is for inputs and table heads.
- Use `List`/`ListRow` for lists, `Stats` for figures, `ViewState` for empty, error and loading.

## Words

- Cut any sentence that repeats the label, title, placeholder or an obvious next step.
- Buttons and labels: one to three words, sentence case. Say "Run", not "Run this workbook now".
- An empty state is a title and one action. Add a sentence only if the action is not obvious.
- Show status by exception: running, failed, needs review. Finished, active, default and enabled get no badge.
- Leave out counts of zero, "updated just now", and icons that only decorate a label.
- Toasts confirm in a few words ("Saved", "3 removed").
- Show the main thing directly. A disclosure is for advanced or rarely used options, never for the page's point.

## Never cut

- Cost, spend limits and credits before a run; what a send, delete or export will affect; privacy and consent
  notes; permission and error messages with their recovery action.
- Any working feature. If a control leaves the surface, it moves to a menu or disclosure.
- Accessible names, focus order, live regions, 44px touch targets, 12px minimum text.

## Checks

`bun run lint`, `bun run build`, `bun test tests`, `bunx playwright test`, `bun run audit:clutter`.
