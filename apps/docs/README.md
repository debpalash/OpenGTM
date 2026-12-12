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

The `demo` environment serves the static site on a separate `opengtm-demo`
Worker at `workers.dev`. It does not change `opengtm.palash.dev` or expose a
workspace. `/demo` opens the account explorer at `/try/`. The browser reads
a bundled company snapshot; no database, SMTP or provider credentials are needed.

From `apps/docs`, preview the exact Worker assets without signing in:

```bash
bun run build
bun run cf:deploy --env demo --dry-run
bun run cf:preview --env demo --local --port 8791
```

Open [the demo](http://localhost:8791/demo), switch companies and copy an example
link. Open it in another window to check the original draft, not your edits.

To publish, enable a `workers.dev` subdomain in the target Cloudflare account,
then run `bunx wrangler login` and `bun run cf:deploy --env demo`. Append
`/try/` to the returned URL. **Omitting `--env demo` targets the production
docs site** and its `opengtm.palash.dev` custom domain.

Alternatively, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub
Actions secrets and run **Docs site → Run workflow → demo** on the reviewed
branch. The workflow checks the public page and prints its share link.
Production additionally requires access to the `palash.dev` zone.
