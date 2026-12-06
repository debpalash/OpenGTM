# AGENTS.md

A guide for coding agents (and humans in a hurry) working in OpenGTM, an
open-source, self-hosted alternative to Clay. Licence AGPL-3.0. Read
[`CONTRIBUTING.md`](./CONTRIBUTING.md) for the full rules; this file is the short,
actionable version.

## Layout

| Path | What it is |
|---|---|
| `apps/backend-go/` | The backend, one Go module. `cmd/` has the binaries: `api`, `worker`, `scheduler`, `mcp`, `migrate`, `seed`, `suppressnorm`, `providersim`. Everything else is in `internal/` (one package per concern: `api`, `wbcrud`, `runplan`, `records`, `tenancy`, `mcp`, `manifest`, `providers`, ...). |
| `apps/backend-go/internal/db/` | `schema.sql` (generated), `queries/*.sql` (hand-written sqlc queries), `gen/` (generated Go; never edit). |
| `apps/backend-go/internal/migrate/migrations/` | goose migrations (`NNNNN_name.sql`). |
| `apps/backend-go/internal/mcp/` | The MCP server: stdio, SSE and Streamable HTTP transports, tool catalog, write gate. |
| `apps/web/` | The web UI (Vite, React, TypeScript, Bun). Embedded into the API binary for release builds. |
| `apps/docs/` | Documentation site (Astro Starlight). `public/llms.txt` and the generated `public/llms-full.txt` are for LLM readers. |
| `apps/native/` | Desktop and mobile shells. |
| `apps/browser-service/` | The only Python: an internal browser automation service (Python 3.13, uv). |
| `gtm/` | Go-to-market planning, goals and rules for agents doing GTM work. |
| `docs/` | Design docs, runbooks, ADRs, examples. |
| `infra/`, `docker-compose*.yml` | nginx and Compose stacks. |

## Build and test

From the repository root (the Makefile is the source of truth; there is no root
workspace):

```bash
make build      # web UI + bin/opengtm-{api,worker,mcp,scheduler,seed,migrate} + bin/suppressnorm
make migrate    # apply schema migrations (DATABASE_URL = owner credentials)
make run        # start api + worker + scheduler in the background; make kill stops them
make dev        # Vite dev server for apps/web
make test       # go vet + go test (apps/backend-go), web lint + build
make up / down  # the Docker Compose stack
```

Backend, from `apps/backend-go`:

```bash
go build ./...
go vet ./...
go test ./...                                   # unit tests, no database
go test -tags integration ./...                 # needs TEST_DATABASE_URL (see below)
go test -race -tags integration ./internal/mcp  # one package
make sqlc && make sqlc-check                    # after touching db/queries or the schema
```

Integration tests need `TEST_DATABASE_URL` pointing at a **migrated** Postgres
with owner credentials: create a database, run
`DATABASE_URL="$TEST_DATABASE_URL" go run ./cmd/migrate up`, then run the tests.
Without the variable they skip. Tests that share a database serialize through an
advisory lock, so use a database of your own when several agents work at once.
Some tests depend on line endings and fail on Windows only; CI on Linux is the
reference.

Frontend, from `apps/web`: `bun install --frozen-lockfile`, `bun run lint`,
`bun run build`. Docs, from `apps/docs`: `bun install`, `bun run build`
(regenerates `public/llms-full.txt` first), `bun run llms` to regenerate only
that file. Browser service: `cd apps/browser-service && uv sync && uv run pytest`.

## Conventions

- **DCO sign-off is mandatory.** Every commit needs a `Signed-off-by:` line:
  `git commit -s`. A first PR also needs the CLA line described in
  `CONTRIBUTING.md`. Never commit secrets (`.env`, tokens, credentials).
- **Commit messages and PR scope.** One focused change per PR. `CONTRIBUTING.md`
  asks for Conventional Commits (`feat(mcp): ...`); follow whatever the
  maintainer asked for in the task if it differs. Keep the diff free of
  unrelated reformatting (several files use CRLF on Windows checkouts; do not
  rewrite line endings).
- **Database access goes through sqlc.** Write SQL in `internal/db/queries/*.sql`,
  run `make sqlc`, commit the generated `internal/db/gen/` output. Do not hand-edit
  `gen/`, and do not build SQL by string concatenation with user input (the few
  dynamic queries, such as `records` and `wbcrud` row queries, are whitelisted and
  parameterised; copy their pattern).
- **Schema changes are goose migrations.** Add
  `internal/migrate/migrations/NNNNN_short_name.sql` with the next free number,
  `-- +goose Up` only, additive. Then `make schema`, `make sqlc`, and bump
  `config.RequiredGoSchemaVersion` if Go code needs the change. Never edit an
  applied migration. See `apps/backend-go/internal/migrate/migrations/README.md`
  and `docs/MIGRATIONS.md`.
- **Tenancy is row-level security.** Tenant tables carry `workspace_id` with
  forced RLS, and the runtime role is `NOBYPASSRLS`. Read and write tenant data
  inside `tenancy.InWorkspace(ctx, pool, workspaceID, fn)` (or the transaction a
  caller already opened that way); never from a bare pool connection, never as a
  superuser, and never take the workspace from request arguments when a
  resolved identity has one. A new tenant table needs `workspace_id`, RLS enabled
  and forced, and a cross-tenant isolation test. Tables in the identity plane
  (users, workspaces, members, app settings) are the documented exceptions.
- **Security-sensitive areas** (auth, tenancy/RLS, SSRF URL guard, egress, secrets,
  outbound fetches, LLM prompt handling): say so in the PR description. Outbound
  HTTP uses the egress/URL-guard clients, not `http.DefaultClient`. Do not report
  exploitable vulnerabilities in public issues; see `SECURITY.md`.
- **Providers** are mostly declarative YAML manifests under
  `apps/backend-go/internal/manifest/builtin/manifests/`; ship a golden fixture
  test with a new one, and keep credentialed providers opt-in and inert by default.
- **MCP tools** follow `internal/mcp`: read tools take a capability and read through
  `Deps.RunInWorkspace`; write tools go through the write gate (role, cap,
  idempotency, audit). New tools must be added to the catalog and covered by the
  catalog tests. Tool files named `tools_*.go` may not import domain packages
  directly (see `TestNoToolImportsDomainPackagesDirectly`).
- **Tests** accompany behaviour changes. Prefer table tests; integration tests live
  next to the code behind `//go:build integration`.
- **Go style:** `gofmt`, `go vet` clean, errors wrapped with context, no secrets or
  customer data in logs.

## GTM actions are governed separately

Anything that touches the outside world on the project's behalf (outreach, email or
LinkedIn sends, scraping, posting, listings, launches, claims about the product) is
a go-to-market action, not a coding task. Before you do one, or write code that
does one, read [`gtm/RULES-OF-ENGAGEMENT.md`](./gtm/RULES-OF-ENGAGEMENT.md). Its
section 1 sorts actions into ALLOWED, GATED and FORBIDDEN; **a FORBIDDEN item has no
human override**, and GATED items need an explicit human approval. Goals and current
status are in `gtm/GOAL.md` and `gtm/STATUS-2026-12.md`. When in doubt, draft and
stop; do not send.

## Doing the work

- Start in the package you are changing and read its neighbours before adding a new
  abstraction. This codebase prefers small packages with a narrow job.
- Run `go build ./...`, `go vet ./...` and the tests for the packages you touched
  before declaring done; run the integration tests for SQL, RLS or MCP changes.
- Do not push, publish, tag or open PRs unless the task says to. Do not publish
  `server.json` to the MCP Registry; that is a maintainer action.
- If a task conflicts with a rule above, stop and say so instead of working around it.
