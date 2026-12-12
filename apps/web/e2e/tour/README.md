# From funding news to a first draft

[Watch the desktop tour](../../../../docs/assets/opengtm-outreach.mp4) or
[try the workflow in a demo workspace](../../../../README.md#try-one-account-from-research-to-outreach).

The tour runs the built OpenGTM web app in Chromium. Playwright provides the fictional company records,
research and starting draft in memory. The annotations and close-ups belong to the video.
No server, workspace credentials, model or email account is needed.

## What happens in the video

| Time | Action |
| --- | --- |
| 0:00 | Northwind just raised $24M. Search Companies for Northwind Logistics and open its record. |
| 0:05 | Expand **Outreach brief**. The saved research links the funding to two cold storage hubs in Rotterdam. The brief identifies temperature changes at handoffs as a possible concern. |
| 0:13 | Choose **Draft outreach**. The research link follows the draft. Change the subject to “Handoffs at the Rotterdam hubs” and ask Maya “Could I send our cold chain checklist?” |
| 0:24 | Choose **Save draft sequence**. The draft is ready for review with activation disabled. Nobody was enrolled or emailed. |

## Replay and record

From `apps/web`, with Bun and Node installed, prepare the dependencies and build once.

```sh
bun install --frozen-lockfile
bunx playwright install chromium
bun run build
```

Run the tour locally. Omit `--headed` to record without opening a browser window.

```sh
bunx --no-install playwright test -c e2e/tour/playwright.config.ts --headed
```

The browser uses intercepted requests for the build and fixture data. The test checks the source link,
subject, edited message and draft status. Unexpected writes fail the test. The draft disappears when
the test ends. Each run replaces the previous recording under `.run/outreach-tour/` at the repository root.

To export the new `video.webm`, run this in the directory containing that file with FFmpeg on your path.
Check the opening frame before replacing the README video. The one-second trim removes browser startup
on the machine used for this recording.

```sh
ffmpeg -ss 1 -i video.webm -an -c:v libx264 -crf 16 -preset medium -pix_fmt yuv420p -movflags +faststart opengtm-outreach.mp4
```
