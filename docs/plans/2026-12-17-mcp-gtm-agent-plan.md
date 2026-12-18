# MCP for GTM agents: audit, gap table and roadmap

Status: **proposal, awaiting approval** · 2026-12-17 · area `apps/backend-go/internal/mcp`

Goal: make OpenGTM's MCP server the tool surface a GTM agent reaches for first, so
it can research, enrich, build lists, draft outreach for human review, watch
outcomes, and write what it learned back into the workspace. The workspace should
get more useful to the agent the longer it is used.

Hard limits, from [`gtm/RULES-OF-ENGAGEMENT.md`](../../gtm/RULES-OF-ENGAGEMENT.md):

- Any cold email is **GATED**: human approval, logged, basis recorded. Never autonomous.
- LinkedIn automation of any kind, scraping behind a login, cold SMS, and cold email
  to DE/AT are **FORBIDDEN**. No MCP tool will ever do these, and none is proposed.
- Buying lead data is **GATED** (you become a controller on purchase).
- No tool in this plan sends email or any other message. The only path to a send
  stays the existing one: a human starts a sequence in the UI (admin role, SMTP
  configured, `consent_basis` set, physical-address footer set, delivery enabled).

## 1. What exists today

### Transport and protocol

- stdio, SSE, and Streamable HTTP (`POST/GET/DELETE /mcp`).
- `initialize` advertises **tools only**. There is no `resources/*` or `prompts/*`
  support, so there is no way to hand an agent workspace context, an ICP, or a
  playbook except through tool calls.
- Tokens: `ycp_…` bearer tokens minted by a workspace admin
  (`POST /api/mcp/tokens`), each with a capability list. The web UI only mints
  `records:read` tokens; the other capabilities are minted through the API.

### The write gate (`write.go`, `caps.go`)

Every write tool runs: capability check, `MCP_WRITE_ENABLED` flag, per-tool gate,
**live** workspace role check, per-workspace in-flight limit, then one
transaction holding cap reservation (`MCP_MAX_WRITES_PER_DAY`), idempotency key,
the write, and settlement. Every attempt (including denials) is audited.
Cost-bearing read tools reserve against `MCP_MAX_ENRICH_PER_DAY`.

### The 21 tools

| Tool | Cap | R/W | Role | Touches outside world? |
|---|---|---|---|---|
| `find_leads` | `leads:read` | R | member | no |
| `get_lead_detail` | `leads:read` | R | member | no |
| `get_pipeline_stats` | `leads:read` | R | member | no |
| `enrich_company` | `leads:read` | R (cost) | member | **yes**: scrapes the lead's public website (logged out) |
| `verify_email` | `leads:read` | R (cost) | member | **yes**: SMTP RCPT probe |
| `get_hiring_signals` | `leads:read` | R (cost) | member | **yes**: public job-post lookups |
| `score_lead` | `leads:read` | R | member | no |
| `get_company` | `records:read` | R | member | no |
| `search_companies` | `records:read` | R | member | no |
| `list_workbooks` | `records:read` | R | member | no |
| `get_run_status` | `records:read` | R | member | no |
| `estimate_run_cost` | `records:read` | R | member | no |
| `create_lead` | `leads:write` | W | editor | no |
| `update_lead` | `leads:write` | W | editor | no |
| `enroll_leads` | `sequences:enroll` | W | editor | no (enrolment only; nothing sends until a human starts the sequence) |
| `create_workbook` | `workbooks:write` | W | editor | no |
| `create_automation` | `automations:write` | W | admin | indirectly (outreach actions need the legacy-outreach flag) |
| `send_email` | `outreach:send` | W | admin | **yes: sends email** (see §5, decision D1) |
| `delete_lead` | `leads:delete` | W | admin | no |
| `delete_workbook` | `workbooks:delete` | W | admin | no |

The first 15 are a byte-for-byte port of the old Python catalog (`catalog.go`,
generated, pinned by fixtures for `leads:read` tokens). New tools are appended to
`publicSpecs` and never change what a `leads:read`-only token lists.

## 2. Gap table: UI / REST versus MCP

"REST" lists the routes an agent would need. "Copilot" marks what the in-app
copilot (`internal/copilot`) can already do, which is often the closest reusable
implementation.

| Area | What the product can do (REST / UI) | Copilot | MCP today | Gap |
|---|---|---|---|---|
| **Workspace context** | workspace settings, record workflows (`/api/records/{kind}/workflow`), templates gallery, connector catalog, provider stats | partial (`chat_memories`, per user, no RLS) | none | **No schema/ICP/context read, no memory.** Agent starts cold every session. |
| **Find: web** | `/api/v2/search/unified`, `/api/collect`, Monid/Tavily + Searx + DDG in `leadweb` | `start_collection` | none | No web search. Monid (PR #249) is unreachable from MCP. |
| **Find: people** | `POST /api/records/company/find-people`, `/api/person/enrich` | `find_people_at_company`, `verify_people_at_company`, `enrich_people_contacts` | none | Cannot find buyers at an account. |
| **Records: companies** | list, get, history, export, patch, create, imports, snapshots | n/a | `get_company`, `search_companies` | No create/update, no history. |
| **Records: people** | `/api/records/person…`, `/api/person/{id}`, history | n/a | none | **No person read at all.** |
| **Leads (legacy)** | list, get, timeline, similar, status, dedup, score, tech-stack, domain-intel | most | find/get/stats/score/create/update/delete | No timeline, no similar, no dedup. |
| **Enrich: workbooks** | create, columns, run, stop, estimate, refresh policy, export, generate-column | `add_agent_column`, `set_workbook_refresh`, `execute_plan` | create, list, status, estimate, delete | **Cannot add columns, add rows, or run a workbook.** Cannot read rows. |
| **Research playbooks** | CRUD, runs, results, cancel, retry | n/a | none | Cannot run or read playbook research. |
| **Segment: audiences** | CRUD, members, accounts, refresh, events | n/a | none | Cannot build or inspect a segment. |
| **Engage: sequences** | list, get, create, update, edit draft, delete, start, pause, enroll, execute, stats, sends | `suggest_outreach` | `enroll_leads`, `send_email` | **Cannot see sequences, create a draft sequence, or read stats.** |
| **Engage: drafts** | `GET /api/outreach/drafts[/{id}]` (grounded drafts, never sent) | `draft_grounded_outreach` | none | Cannot read the review queue. |
| **Engage: suppressions** | list, add, remove | n/a | checked inside `enroll_leads` | Cannot add a "do not contact" from a reply. |
| **Observe: replies and outcomes** | sequence stats (sent, opened, replied, bounced), sends list, inbound IMAP classification, lead timeline | n/a | none | **No outcome reads, so no learning loop.** |
| **Signals and watches** | signals list/counts/analytics/mark-read/scan, watches CRUD/poll/signals | `add_signal_trigger`, `track_account_signals` | `get_hiring_signals` (one-shot) | Cannot read the signal feed or set a watch. |
| **Automations** | triggers CRUD, pause/resume, preview, run, runs | `add_signal_trigger` | `create_automation` | No list, no pause, no run history. |
| **Destinations (ads, CRM)** | audience destinations CRUD/sync, HubSpot connect/sync | n/a | none | Out of scope for now (GATED, see §3). |
| **Analytics** | overview, pipeline, enrichment, collection, signals analytics, record figures | `get_lead_stats` | `get_pipeline_stats` | No record-level or outreach-level analytics. |
| **Entities** | merge, split, review queue | n/a | none | Low priority for agents. |

The three biggest gaps for a GTM agent, in order:

1. **No memory and no context.** The agent cannot learn the ICP, what worked, or
   what the user told it last week. This is what makes a workspace "grow with the
   user", and nothing in MCP supports it.
2. **No outreach loop.** The agent can enrol leads but cannot see sequences,
   create one for review, or read how it performed.
3. **No people, no web search.** Research stops at the company and at the
   database; Monid/Tavily search is not reachable.

## 3. Roadmap by agent job

Legend: **R** read, **W** write (through the write gate), **$** cost-bearing
(reserves `MCP_MAX_ENRICH_PER_DAY`), **OUT** reaches a third party (logged-out
public data or a paid API; audited and capped), **GATED** needs an explicit human
approval outside MCP and is therefore *not* an MCP action. Proposed new
capabilities are in *italics*.

### 3.1 Understand the workspace

| Tool / resource / prompt | Kind | Cap | Notes |
|---|---|---|---|
| `get_workspace_context` | R | `records:read` | One call that orients an agent: workspace name, record counts by kind, accepted field names per kind, workbooks (top 20), sequences (top 20, status), active watches count, the caller's capabilities, plus pinned memory (ICP, positioning, rules). |
| `opengtm://workspace/context` | resource | `records:read` | Same payload as a resource, so clients can attach it at session start. |
| `opengtm://workspace/icp` | resource | *`memory:read`* | The ICP memory entries rendered as markdown. |
| `opengtm://workspace/memory` | resource | *`memory:read`* | All active memory, grouped by kind. |
| `search_memory` | R | *`memory:read`* | Keyword search over workspace memory (kind filter, limit). |
| `remember` | W | *`memory:write`* | Add or update one memory entry: `kind` ∈ {`icp`, `positioning`, `persona`, `playbook`, `learning`, `preference`, `note`}, `title`, `body` (markdown, ≤ 8 KB), `tags`, optional `subject` (company/person/lead id it is about). Upsert by (`kind`, `title`). Editor. |
| `forget` | W | *`memory:write`* | Archive (soft delete) one memory entry. Editor. |

Memory is a **new tenant table** `workspace_memory` (workspace_id, forced RLS,
cross-tenant isolation test). It is shared by the workspace, not per user, and
records who wrote each entry (token id or user id) and its source (`mcp`, `ui`).
The existing `chat_memories` table is per-user chat recall without RLS and is not
reused.

### 3.2 Find and enrich

| Tool | Kind | Cap | Notes |
|---|---|---|---|
| `web_search` | R $ OUT | `records:read` | Public web search through `leadweb` (Monid/Tavily, then Searx/keyed engines). Logged-out public results only. Max 20 results, query ≤ 400 chars. |
| `search_people` | R | `records:read` | Shared Person records by name, title, company, any field. |
| `get_person` | R | `records:read` | Accepted fields, employment, version. |
| `get_record_history` | R | `records:read` | Field-level change history for a company or person (what changed, from which source). |
| `get_lead_timeline` | R | `leads:read` | Lead events, enrichment and outreach in time order. |
| `find_people_at_company` | R $ OUT | `records:read` | Phase 2. Reuse the copilot implementation. |
| `upsert_company` / `upsert_person` | W | *`records:write`* | Phase 2. Through `records.Apply` with `source = mcp`, optimistic `expected_version`. |
| `add_workbook_rows`, `add_workbook_column`, `run_workbook` | W $ | `workbooks:write` | Phase 2. `run_workbook` requires a fresh `estimate_run_cost` and a `max_spend_usd` argument; refuses above it. |
| `run_research_playbook`, `get_playbook_results` | W $ OUT / R | `workbooks:write` / `records:read` | Phase 2. |
| Buying lead data from a paid list vendor | **GATED** | none | Not an MCP action. |
| Any scraping behind a login, LinkedIn automation | **FORBIDDEN** | none | Never built. |

### 3.3 Segment

| Tool | Kind | Cap | Notes |
|---|---|---|---|
| `list_audiences`, `get_audience_members` | R | `records:read` | Phase 2. |
| `create_audience` | W | *`audiences:write`* | Phase 2. Filter-defined, refresh on schedule. |
| `sync_audience_to_destination` (ads, CRM) | **GATED** | none | Pushes personal data to a third party. Stays a UI action. |

### 3.4 Draft and review outreach

The agent prepares; a human approves and starts. Nothing here sends.

| Tool | Kind | Cap | Notes |
|---|---|---|---|
| `list_sequences` | R | *`outreach:read`* | id, name, status, step count, enrolment counts, consent basis present. |
| `get_sequence` | R | *`outreach:read`* | Steps (subject, body, delay), settings, status. |
| `create_sequence` | W | *`sequences:write`* | Always created in status `draft`. Steps, delays, consent basis. Editor. A human reviews it in the UI and presses Start; MCP has no start tool. |
| `update_sequence_draft` | W | *`sequences:write`* | Edit steps of a sequence that is still `draft` or `paused`. Refused for `active`. Editor. |
| `pause_sequence` | W | *`sequences:write`* | Stopping is always safe, so the agent may pause (e.g. after a complaint). Admin, matching REST. |
| `list_outreach_drafts`, `get_outreach_draft` | R | *`outreach:read`* | The grounded-draft review queue, with evidence per sentence. |
| `add_suppression` | W | *`sequences:write`* | Agent can honour an opt-out it read in a reply. Never removes. Editor. |
| `start_sequence`, `execute_sequence` | **GATED** | none | Human-only in the UI. Not exposed. |
| `send_email` (existing) | **GATED** | `outreach:send` | See decision D1. |

### 3.5 Observe replies and outcomes

| Tool | Kind | Cap | Notes |
|---|---|---|---|
| `get_sequence_performance` | R | *`outreach:read`* | Sent, delivered, opened, replied, bounced, unsubscribed, per step, plus rates; recent sends with reply classification (human, out-of-office, bounce). |
| `list_signals` | R | `records:read` | Signal feed (hiring, funding, job change, website change), filter by type and lead, cursor paging. |
| `list_watches` | R | `records:read` | Phase 2: `create_watch` (W, *`watches:write`*) after. |
| `get_workspace_analytics` | R | `records:read` | Pipeline, enrichment coverage, record figures, provider spend this month. |

### 3.6 Close the loop

| Tool | Kind | Cap | Notes |
|---|---|---|---|
| `update_lead` (existing) | W | `leads:write` | Status changes after a reply. |
| `remember` with `kind = learning` | W | *`memory:write`* | "Subject lines naming the integration got 3× the replies in sequence X." Linked to the sequence or segment it came from. |
| `remember` with `kind = icp` | W | *`memory:write`* | ICP refinements, so the next list is built on what worked. |

### 3.7 Prompts (MCP `prompts/*`)

Prompts are templates the client shows to the user; each tells the agent which
tools to call and in what order, and to read memory first.

| Prompt | Arguments | What it does |
|---|---|---|
| `research_account` | `company` | Read context + memory, look up the company, web search, people, signals; write a brief and a `note` memory. |
| `build_target_list` | `description`, `size` | Read ICP, search records, estimate cost, create a workbook; never runs paid enrichment without showing the estimate. |
| `draft_outreach_for_review` | `segment` or `lead_ids`, `goal` | Read ICP, persona and past `learning` memory, create a **draft** sequence and enrol leads; ends by telling the user to review and start it in the UI. |
| `review_outcomes` | `sequence_id` (optional) | Read performance and replies; update lead statuses; write `learning` memory; suggest ICP changes as a `remember` the user can confirm. |
| `weekly_pipeline_review` | none | Analytics + signals + sequences summary for the week. |

## 4. Phase 1: what I propose to build now

Ordered by value; each line is one or two focused commits.

1. **Protocol: resources and prompts.** `initialize` advertises `resources` and
   `prompts`; add `resources/list`, `resources/read`, `prompts/list`,
   `prompts/get`, capability-filtered like `tools/list`. Tools-only clients are
   unaffected.
2. **Workspace memory.** Migration `00011_workspace_memory.sql` (RLS, forced),
   sqlc queries, a small `internal/wsmemory` package, tools `search_memory`,
   `remember`, `forget`, resources `…/memory` and `…/icp`. New caps
   `memory:read`, `memory:write` (added to the token-mint allowlist).
3. **Context.** `get_workspace_context` tool + `opengtm://workspace/context`
   resource.
4. **People and history.** `search_people`, `get_person`, `get_record_history`,
   `get_lead_timeline`.
5. **Outreach reads.** `list_sequences`, `get_sequence`,
   `get_sequence_performance`, `list_outreach_drafts`, `get_outreach_draft`
   (new cap `outreach:read`).
6. **Draft-only outreach writes.** `create_sequence` (draft), `update_sequence_draft`,
   `pause_sequence`, `add_suppression` (new cap `sequences:write`).
7. **Signals and analytics.** `list_signals`, `get_workspace_analytics`.
8. **Web search.** `web_search` through `leadweb` (wire the searcher into
   `cmd/mcp`; reserves the enrich cap).
9. **Prompts.** The five prompts in §3.7.
10. **Docs.** `apps/docs/.../integrations/mcp.md` (capabilities, tools,
    resources, prompts, the outreach review rule), `public/llms.txt`,
    regenerate `llms-full.txt`.

That is about 22 new tools, 3 resources, 5 prompts, 5 new capabilities and one
migration. Phase 2 (records writes, workbook rows/columns/run, playbooks,
audiences, watches, people finder) follows the same pattern and is a separate
approval.

Conventions held throughout: reads take a capability and go through
`Deps.RunInWorkspace`; writes go through the write gate with a role floor and
idempotency; files named `tools_*.go` reach data only through ports, and new
domain reads live in non-`tools_` files (as `read_more.go` does today); every new
tool is in `publicSpecs`, `CheckRegistry`, and the catalog tests; integration
tests run with `TEST_DATABASE_URL`, including a cross-tenant test for the new
table and for each new read tool.

## 5. Decisions for the owner

- **D1. Existing `send_email`.** Today an admin token with `outreach:send` can
  enqueue an ad-hoc email to any lead when `AUTOMATIONS_ALLOW_LEGACY_OUTREACH` is
  on, which skips the human Start step. Options: (a) require `sequence_id` of an
  `active` sequence (a human already approved it) and refuse ad-hoc sends;
  (b) leave it as is (off by default, admin only, flag-gated); (c) remove it from
  the catalog. **Recommended: (a).**
- **D2. Is `web_search` GATED?** It sends the query to Monid/Tavily or a search
  engine and returns public, logged-out results; RoE lists logged-out research as
  ALLOWED. **Recommended: not GATED, but cost-capped, audited, and labelled OUT.**
- **D3. New capabilities** `memory:read`, `memory:write`, `outreach:read`,
  `sequences:write` (and later `records:write`, `audiences:write`,
  `watches:write`) rather than widening `records:read`, so existing
  read-only tokens do not silently gain outreach data. **Recommended: yes.** The
  web UI's mint form (owned by the UI session) can add them later; until then they
  are minted through `POST /api/mcp/tokens`.
- **D4. Memory is workspace-shared**, not per user, with author recorded.
  **Recommended: yes**, since ICP and learnings belong to the team.

## 6. Done when

- This plan is approved (with D1–D4 answered).
- Phase 1 tools, resources and prompts are built in small commits with DCO
  sign-off.
- `go build ./...`, `go vet ./...`, `go test ./...` and
  `go test -race -tags integration ./internal/mcp` pass (CRLF-only Windows
  failures noted; Linux CI is the reference).
- MCP docs and `llms.txt` describe the new surface and the review rule.
- Nothing pushed, no PR, no `server.json` publish.
