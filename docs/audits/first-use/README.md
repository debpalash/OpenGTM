# First-use study

Use five separate sessions with people who have never used OpenGTM. The goal is to learn where a newcomer gets stuck between opening a workspace and saving a useful draft. This is a facilitator guide. No participant results have been collected.

## Before each session

Give the participant an empty, disposable workspace with editing access. Use a local test server with no provider keys, mail accounts or running workers. Prepare a separate Global 100 demo workspace for the final task. Keep the starting workspace empty. Use only sample records.

Ask permission to take anonymous notes. Explain that the product is being tested and the participant can stop at any time. Avoid collecting names, contact details, credentials or recordings.

## Read one prompt at a time

1. “Explore the example companies without spending money. What can you tell me about Stripe?”
2. “Show me the next company. Now return to the home screen and find that same list again.”
3. “Where would you check what research will cost? Stop before starting a run.”
4. Switch to the prepared demo workspace. “Find Amazon, check where its research came from and save a draft that uses one fact from it. Leave it unsent.”

Start the timer at the first prompt. Record time to the first visible company in the workbook. The overview preview alone does not count. After 60 seconds record a miss and let the person continue. Avoid giving directions. If they ask for help, first ask what they expected to happen. Record any hint and mark that task assisted.

## Record one row per session

Use U for unaided, H for a hint and X for incomplete. Ask which action felt risky and which label they would change.

| Session | Device | First company (s) | Explore | Resume | Check cost | Save draft | First hesitation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | | | | | | | |
| 2 | | | | | | | |
| 3 | | | | | | | |
| 4 | | | | | | | |
| 5 | | | | | | | |

Report the number who reached the first company unaided within a minute and the number who completed each task unaided. Keep assisted completions separate. Prioritize any accidental run or send, then repeated points of confusion. Recheck changes with new participants.

The [automated browser journey](../../../apps/web/e2e/real/README.md) checks whether these paths work. It cannot tell us whether a person will find them.

## Automated baseline

One local Chromium run on December 13, 2026 used the production web build, Go API and a fresh PostgreSQL 19 database. The browser used scripted input. The phone viewport was emulated. Keep these screenshots out of the participant instructions.

| Check | Result |
| --- | --- |
| [First visit](first-visit.png) through setup to the first company in the workbook | 2.06 seconds from opening the app |
| Preview and resume | The first four company names matched the workbook and the same workbook reopened |
| [Phone workbook](phone-workbook.png) | The preview button and editable company fit side by side at 390 px |
| Search across 100,001 synthetic leads | 342 ms to the lowest-ranked lead. The CSV contained only that lead |
| Search a 50,000-row workbook | 589 ms to find row 50,000 |
| [Research to draft](research-draft.png) | The server returned the saved source, subject, body and draft status |
| API and authentication responses | 969 successful responses, including one setup status check |

The run used `OPENGTM_E2E_SKIP_RUN=1`, `OPENGTM_E2E_SCALE=1` and `OPENGTM_E2E_DEMO=1`. A separate live GLEIF lookup verified a public company name and legal entity identifier. The scale fixture measures reads after loading the data directly. It does not measure import throughput or concurrent use. No outreach was sent.
