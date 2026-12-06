# OpenGTM docs site

Astro 7.3 + [Starlight](https://starlight.astro.build) + `starlight-openapi`.
Published at **https://opengtm.palash.dev** as a Cloudflare Worker with static
assets (see `wrangler.jsonc`).

```bash
bun install                 # from the repo root (workspace)
bun run --cwd apps/docs dev # http://localhost:4321
bun run --cwd apps/docs build
bun run --cwd apps/docs preview            # add --ignore-lock to run several previews at once (Astro 7.3)
```

## REST API reference

`openapi/openapi.json` is rendered under `/api/`. It is a snapshot exported from
the 3.x Python app; the generator (`scripts/export_openapi.py`) was removed with
that runtime and the Go API does not yet export its own spec, so edit or replace
the file by hand and verify routes against a running server.

## Deploy

```bash
bunx wrangler login
bun run --cwd apps/docs build
bun run --cwd apps/docs cf:deploy
```

The `custom_domain` route in `wrangler.jsonc` binds `opengtm.palash.dev` on
the first deploy. CI can do the same via `.github/workflows/docs.yml` once the
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets exist.
