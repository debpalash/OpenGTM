# OpenGTM 4.2.0 walkthroughs

Five independent agent sessions used Chromium against separate local Go and PostgreSQL workspaces on 13 December 2026. Each started at Overview with no model, provider credentials, mail accounts or workers. The agents received tasks and access to the browser UI only. External requests were blocked. These observations are for finding defects. The [five-person usability study](README.md) still needs human participants.

| Session | What happened | Release change |
| --- | --- | --- |
| Desktop | Loaded the 25-company sample, previewed records, returned to the workbook and found the price. A single search result still advertised arrow navigation. The wording implied an all-in budget. | Single records omit browsing controls. Review keeps unpriced costs visible alongside Start run. |
| Phone, 390 × 844 | Tried tapping a static sample row, then loaded the workbook, previewed Stripe and Notion, resumed and cancelled run review. The preview control combined a name and domain without a space. | Preview buttons announce the company name. |
| Research to draft | Searched workspace settings before finding the demo under an ellipsis. Saved and reopened an edited Amazon introduction. One source label displayed Amazon but linked to Fortune. | Overview labels the Demo menu. URL observations link to the URL shown. Saved sequence details expose the description, including any saved reference. |
| Keyboard only | Reached the first editable cell after 49 Tab presses. Saving a company name queued a one-cell run. The agent stopped it before execution. Run history showed cancellation and $0 spent. Escape preserved the next value. | Skip to first row bypasses the headers. Grid edits, fill and paste disable reactive runs. A real-backend test checks the workbook remains in Draft after editing and pasting. |
| Assistant | A London hiring request returned no saved matches. Search lost the criteria. The agent found Amazon by shortening the question and saved an editable draft. No recipient was enrolled. | Saved search explains the scope, understands requests for saved details, and carries criteria into a separate search for review. |

## What to check with people

Watch whether they expect to tap the static preview, find the Demo menu, distinguish budget from the next estimate, and notice that returning to the workbook starts at the top. Ask how they would verify claims in a suggested draft and what they think happens when they edit an input with existing results. Grid edits can leave previous results in place until a run is reviewed and started.
