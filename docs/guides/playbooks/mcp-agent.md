# Let an AI agent work the workspace over MCP

**For:** anyone using Claude Code, Codex, Cursor, VS Code or another MCP client who
wants the agent to look up companies, check email validity, score leads and, only
when you allow it, create records. Read the [shared setup and compliance
notes](README.md) first.
**Outcome:** an agent with a scoped, revocable, audited token.

## Steps

1. **Create a read-only credential.** As an admin, open **Settings, Agents**, name
   the agent and choose **Create read credential**. It is valid for 30 days and
   reads accepted Company fields (`records:read`). The token is shown once.
   For the wider read tools (`find_leads`, `enrich_company`, ...) mint a token with
   `leads:read` through `POST /api/mcp/tokens`; see the
   [MCP guide](https://opengtm.palash.dev/integrations/mcp/).
2. **Copy the client configuration.** The same Agents tab can copy MCP
   configuration for Claude Code, Codex, Cursor or VS Code. In Docker Compose the
   server runs over stdio in a one-off container:
   `docker compose --profile mcp run --rm -T --no-deps -e OPENGTM_MCP_TOKEN mcp stdio`.
   An example is in [`docs/examples/mcp-config.json`](../../examples/mcp-config.json).
3. **Point the agent at a record.** On a company choose **Copy company ID**, then
   ask the agent to call `get_company` with it.
4. **Keep writes off.** Write tools (`create_lead`, `update_lead`, `enroll_leads`,
   `create_workbook`, `create_automation`, `send_email`, `delete_lead`,
   `delete_workbook`) do not appear unless the server has `MCP_WRITE_ENABLED=1`
   **and** the token holds the capability. Start without them.
5. **When you enable writes,** grant one capability at a time, set
   `MCP_MAX_WRITES_PER_DAY`, and use an `idempotency_key`. The user's role is
   re-checked at call time, `outreach:send`, `automations:write` and delete tools
   are admin-only, and every attempt (including denials) is written to the audit
   log.
6. **Review, revoke.** Revoke the credential in **Settings, Agents** when done;
   tokens also expire (`MCP_TOKEN_TTL_DAYS`, default 90 for API-minted tokens).

## Example prompts for a read-only agent

- "Look up this company ID and summarize what we know, and what is missing."
- "Which of the hot leads in the pipeline have no verified email?" (`find_leads`,
  `verify_email`)
- "Does this company have hiring signals this month?" (`get_hiring_signals`)

## Providers and cost

The MCP server does no model calls itself: the model cost is your agent client's.
`enrich_company`, `verify_email` and similar tools call providers you have keys for,
capped by `MCP_MAX_ENRICH_PER_DAY`. A workbook created over MCP is subject to the
same ceiling as any other.

## Compliance notes

- An agent with `send_email` can contact real people. Do not grant it to an
  autonomous loop; require a human approval step for sends.
- The agent sees what its token sees: do not give an agent a token for a workspace
  containing data it should not process, and do not paste tokens into a shared
  chat or repository.
- Everything above about cold email, scraping and personal data applies to what an
  agent does on your behalf.
