# OpenGTM docs site

The docs and interactive demo use Astro and [Starlight](https://starlight.astro.build).
Use Bun and Node.js 24 from the repository root:

```bash
cd apps/docs
bun install --frozen-lockfile
bun run dev                 # http://localhost:4321/try/
```

## REST API reference

`openapi/openapi.json` is rendered under `/api/`. It is a snapshot exported from
the 3.x Python app; the generator (`scripts/export_openapi.py`) was removed with
that runtime and the Go API does not yet export its own spec, so edit or replace
the file by hand and verify routes against a running server.

## Cloudflare demo

The `demo` environment deploys the OpenGTM web client to a separate
`opengtm-demo` Worker. Unlike the static `/try/` explorer, this uses a limited
Workers backend in place of the Go server. Companies and the workbook use the
bundled Global 100 snapshot. Drafts are private to the browser session. There
are no sends, imports, provider calls, credentials or live enrichment.

From `apps/docs`, after installing the docs dependencies above:

```bash
bun install --cwd ../web --frozen-lockfile
bun run build:demo
bun run cf:deploy --env demo --dry-run
bun run cf:preview --env demo --local --ip 127.0.0.1 --port 8791
```

Open [the workspace](http://127.0.0.1:8791/). The Worker sets an HttpOnly cookie
and gives each visitor a separate SQLite-backed Durable Object. Tabs in one browser
profile share it. Access ends after one hour, even if the cleanup alarm is delayed.
**End demo** revokes access and deletes the active session data early. Cloudflare's
[recovery backups](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
may persist for 30 days. Do not enter personal or confidential data.

Limits: five drafts, five steps per draft, 25 saves and 600 requests per session.
Per Cloudflare location, each IP is limited to approximately five starts and 120
API requests per minute. [Free-tier quotas](https://developers.cloudflare.com/durable-objects/platform/pricing/)
also apply. The build uses `tar` to package corresponding source in `opengtm-source.tar.gz`.

To publish, enable a `workers.dev` subdomain in the target Cloudflare account,
then run `bunx wrangler login` and `bun run cf:deploy --env demo`. Use the returned
root URL. **Omitting `--env demo` targets the production docs site** and its
`opengtm.palash.dev` custom domain.

Alternatively, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub
Actions secrets and run **Docs site → Run workflow → demo** on the reviewed
branch. The workflow checks the public page and prints its share link.
Production additionally requires access to the `palash.dev` zone.
