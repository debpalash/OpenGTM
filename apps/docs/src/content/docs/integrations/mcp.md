---
title: MCP server
description: Expose OpenGTM to Claude Desktop, Claude Code or any MCP client with scoped, auditable tokens.
sidebar:
  order: 1
---

The Go MCP server (`apps/backend-go/cmd/mcp`, binary `opengtm-mcp`) is a Model Context Protocol server (JSON-RPC 2.0) that gives agents read access to leads,
workbooks and shared company records and, when explicitly enabled, scoped write
access. It speaks three transports: **Streamable HTTP** (recommended for
remote and IDE clients), the older **HTTP+SSE** one, and **stdio**. The stdio and
SSE transports answer `2024-11-05`; Streamable HTTP negotiates `2025-06-18`,
`2025-03-26` or `2024-11-05`.

## Mint a token

Tokens are per workspace and admin-minted:

```bash
curl -X POST $OPENGTM/api/mcp/tokens -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"name": "claude-desktop", "capabilities": ["leads:read"], "ttl_days": 90}'
```

The plaintext `ycp_…` token is returned once; only its hash is stored. List
with `GET /api/mcp/tokens`, revoke with `DELETE /api/mcp/tokens/{id}`. Default
TTL is `MCP_TOKEN_TTL_DAYS` (90; 0 never expires).

Capabilities:

| Capability | Unlocks | Role required at call time |
|---|---|---|
| `leads:read` | the original read tools (`find_leads`, `get_lead_detail`, `get_pipeline_stats`, `enrich_company`, `verify_email`, `get_hiring_signals`, `score_lead`) | any member |
| `records:read` | `get_company`, `search_companies`, `list_workbooks`, `get_run_status`, `estimate_run_cost` | any member |
| `leads:write` | `create_lead`, `update_lead` | editor |
| `sequences:enroll` | `enroll_leads` | editor |
| `workbooks:write` | `create_workbook` | editor |
| `automations:write` | `create_automation` | admin |
| `outreach:send` | `send_email` | admin |
| `leads:delete` | `delete_lead` | admin |
| `workbooks:delete` | `delete_workbook` | admin |

## Configure a client

For a Compose install, Claude Desktop/Code, Codex, OpenCode, Pi (with an MCP
extension), Cursor, Windsurf, or any stdio MCP client can run the Go MCP server over stdio in a one-off
container:

The same configuration is available as a copyable repository example at
[`docs/examples/mcp-config.json`](https://github.com/debpalash/OpenGTM/blob/main/docs/examples/mcp-config.json).

```json
{
  "mcpServers": {
    "opengtm": {
      "command": "docker",
      "args": [
        "compose", "-f", "/absolute/path/to/OpenGTM/docker-compose.yml",
        "--profile", "mcp", "run", "--rm", "-T", "--no-deps", "-e", "OPENGTM_MCP_TOKEN",
        "mcp", "stdio"
      ],
      "env": { "OPENGTM_MCP_TOKEN": "ycp_..." }
    }
  }
}
```

For a native checkout, use `bin/opengtm-mcp` (from `make build`) as the
command with no args, and make sure its `DATABASE_URL` is reachable from the
host.

For HTTP clients, run `opengtm-mcp --sse 3100` (Compose: `--profile mcp`
starts it on `mcp:3100`, internal only). It binds
`127.0.0.1` only (override with `OPENGTM_MCP_SSE_HOST`), serves `GET /sse`
and `POST /message`, and authenticates **every** request with
`Authorization: Bearer`. Put it behind your own TLS proxy before exposing it.

Single-tenant self-hosted installs with `MCP_REQUIRE_AUTH=0` can run keyless
against the `main` workspace (keyless access holds `leads:read` only).

## Streamable HTTP (recommended for remote clients)

Run `opengtm-mcp --http 3101` (default port 3101; it binds `127.0.0.1`, override
with `OPENGTM_MCP_SSE_HOST`, and refuses a non-loopback bind unless
`OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK=true`, which in turn requires
`MCP_REQUIRE_AUTH`). It implements the MCP Streamable HTTP transport
(specification revision 2025-03-26 and later) on one endpoint, **`/mcp`**:

| Method | Behaviour |
|---|---|
| `POST /mcp` | One JSON-RPC message or a batch (up to 32). Answered as `application/json`, or as a single SSE event when the client accepts only `text/event-stream`. Notifications and client responses get `202 Accepted`. |
| `GET /mcp` | Optional server-to-client SSE stream (`Accept: text/event-stream`). This server never initiates messages, so it only carries keep-alive comments. At most 32 are open at once. |
| `DELETE /mcp` | Ends the session named by `Mcp-Session-Id` (`204`). |

- **Auth** is identical to SSE: every request carries `Authorization: Bearer ycp_...`,
  is checked before the body is read, and is subject to the same per-IP failed-auth
  limit. Capability filtering of `tools/list` and `tools/call` is unchanged.
- **Sessions.** `initialize` returns an `Mcp-Session-Id` header. A session is bound to
  the token's workspace and token; a request with an unknown, expired (1 hour idle)
  or foreign session id gets `404`, and the client should initialize again. Clients
  that send no session id still work.
- **Protocol version.** `initialize` answers with the client's `protocolVersion` when
  supported, else the newest (`2025-06-18`). A later `MCP-Protocol-Version` header with
  an unsupported value gets `400`.
- **DNS-rebinding protection.** A request carrying an `Origin` header is refused (`403`)
  unless the origin is loopback or listed in `OPENGTM_MCP_ALLOWED_ORIGINS`
  (comma-separated `scheme://host[:port]`). Non-browser clients send no `Origin` and
  are unaffected. The `Host` header must be loopback, or listed in
  `OPENGTM_MCP_ALLOWED_HOSTS` (comma-separated), or you must have set
  `OPENGTM_MCP_SSE_ALLOW_NONLOOPBACK=true` with no host list.
- **TLS.** The server speaks plain HTTP. Put it behind your own TLS reverse proxy
  before exposing it, and disable response buffering for `/mcp` (the SSE paths need it).

With Compose, override the `mcp` service command to `["--http", "3101"]` and publish
that port to your proxy only.

## Set up your agent

Every example below uses the Streamable HTTP endpoint and a bearer token. Replace
`https://gtm.example.com/mcp` with your URL (`http://127.0.0.1:3101/mcp` for a local
install) and `ycp_...` with the token you minted. Prefer an environment variable over
pasting the token into a file you might commit.

> Client configuration formats change quickly. Items marked **verify** are the ones
> least certain at the time of writing; check them against the client's own docs.

### Claude Code

```bash
claude mcp add --transport http opengtm https://gtm.example.com/mcp \
  --header "Authorization: Bearer ycp_..."
```

Add `--scope user` to make it available in every project, or `--scope project` to
write a shared `.mcp.json` (use `${OPENGTM_MCP_TOKEN}` in the header there instead of
the literal token). Check with `claude mcp list`.

### Claude Desktop

Claude Desktop's config file only launches local (stdio) servers; the Connectors UI
(Settings, Connectors) does not take a static bearer header. Bridge with the
`mcp-remote` package. File location: macOS
`~/Library/Application Support/Claude/claude_desktop_config.json`, Windows
`%APPDATA%\Claude\claude_desktop_config.json`. Requires Node.js.

```json
{
  "mcpServers": {
    "opengtm": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "https://gtm.example.com/mcp",
        "--header", "Authorization:${OPENGTM_AUTH}"
      ],
      "env": { "OPENGTM_AUTH": "Bearer ycp_..." }
    }
  }
}
```

**verify:** the `mcp-remote` flag syntax (`--header "Name:value"` without a space after
the colon is its documented workaround for Windows argument quoting) and that your
Claude Desktop version has not added native custom-header support.

### Cursor

`~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "opengtm": {
      "url": "https://gtm.example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:OPENGTM_MCP_TOKEN}" }
    }
  }
}
```

**verify:** `${env:NAME}` interpolation in `headers`; if your Cursor version does not
expand it, paste the token literally and keep the file out of version control.

### VS Code (GitHub Copilot agent mode)

`.vscode/mcp.json` in the workspace (or run **MCP: Open User Configuration**):

```json
{
  "inputs": [
    { "type": "promptString", "id": "opengtm-token", "description": "OpenGTM MCP token", "password": true }
  ],
  "servers": {
    "opengtm": {
      "type": "http",
      "url": "https://gtm.example.com/mcp",
      "headers": { "Authorization": "Bearer ${input:opengtm-token}" }
    }
  }
}
```

VS Code prompts for the token once and stores it securely.

### Windsurf

`~/.codeium/windsurf/mcp_config.json` (also reachable from the Cascade MCP panel):

```json
{
  "mcpServers": {
    "opengtm": {
      "serverUrl": "https://gtm.example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:OPENGTM_MCP_TOKEN}" }
    }
  }
}
```

**verify:** the remote-server key is `serverUrl` (not `url`) and that `headers` and
`${env:...}` interpolation are supported by your Windsurf version.

### OpenAI Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.opengtm]
url = "https://gtm.example.com/mcp"
bearer_token_env_var = "OPENGTM_MCP_TOKEN"
```

Then export the token in the shell that launches Codex: `export OPENGTM_MCP_TOKEN=ycp_...`.

**verify:** `bearer_token_env_var` and the `url` key for streamable HTTP servers (older
Codex versions only launch stdio servers, and a remote one may need the
`experimental_use_rmcp_client = true` flag).

### Any other client

Point it at `POST https://gtm.example.com/mcp` with `Authorization: Bearer ycp_...`,
`Content-Type: application/json` and `Accept: application/json, text/event-stream`.
Smoke test:

```bash
curl -s https://gtm.example.com/mcp -H "Authorization: Bearer $OPENGTM_MCP_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Tools

Read tools (`leads:read` for the first group, `records:read` where marked):

| Tool | Arguments |
|---|---|
| `find_leads` | `query`, `city`, `tier` (hot/warm/cold), `limit` |
| `get_lead_detail` | `lead_id` |
| `get_pipeline_stats` | none |
| `enrich_company` | `lead_id` |
| `verify_email` | `email` |
| `get_hiring_signals` | `company`, `lead_id` |
| `get_company` (`records:read`) | `company_id` |
| `score_lead` | `lead_id` |
| `search_companies` (`records:read`) | `query`, `limit` (max 100), `offset`: shared Company records by name or any field value |
| `list_workbooks` (`records:read`) | `limit` (max 200): id, name, status and row counts, newest first |
| `get_run_status` (`records:read`) | `workbook_id`: status, total and completed rows, progress and last run time |
| `estimate_run_cost` (`records:read`) | `workbook_id`, optional `view_id`, `search`: worst and best case provider spend from the price catalog (same figure as the run-estimate API; not an invoice or a spend ceiling) |

`get_run_status` reports the workbook's stored run counters; OpenGTM has no separate run
record to look up by id.

Write tools appear in `tools/list` only when `MCP_WRITE_ENABLED=1` **and** the
token holds the capability: `create_lead`, `update_lead`, `enroll_leads`,
`create_workbook`, `create_automation`, `send_email`, `delete_lead`,
`delete_workbook`. All accept an `idempotency_key`.

### Sending is never autonomous

`enroll_leads` and `send_email` cannot send mail by themselves. They create
pending approvals that a person approves in OpenGTM, and recipients in Germany
and Austria are blocked outright. `send_email` returns `status: skipped` with
`skip_reason: approval_pending` (or `jurisdiction_blocked`). See
[Human approval and the Germany/Austria block](/guides/outreach/#human-approval-and-the-germanyaustria-block).

## The write gate

Six checks stand between a write tool call and a database row:

1. The token must hold the capability (missing tools are not even listed).
2. `MCP_WRITE_ENABLED` must be on globally.
3. The user's role is re-checked live; a downgrade to viewer denies the call
   even with a valid token.
4. A per-workspace daily write cap (`MCP_MAX_WRITES_PER_DAY`, 0 = unlimited)
   and idempotency reservation.
5. The token's bound workspace wins; arguments naming another workspace are
   ignored.
6. Exactly one audit row per attempt, including denials.
