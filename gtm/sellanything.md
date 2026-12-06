# OpenGTM: SellAnything, the narrative plan

As of 2026-12-06. Status: proposal for the owner. Binding constraints: [RULES-OF-ENGAGEMENT.md](RULES-OF-ENGAGEMENT.md).

## The decision in one paragraph

Make **SellAnything** the moat by turning the product into the safest place to hand selling to an agent. You describe what you sell, and an agent proposes who buys it, where to find them and what to say. You see the bill before anything is spent, and nothing goes out until you approve it. "Anything" is the ambition. The honest scope at launch is **anything sold to businesses**: SaaS, software, services, local services and physical goods sold B2B. Consumer selling is out of scope, and we say so publicly.

## Why this wins

The market has split into two camps, and the space between them is empty.

| Position | Who holds it | Status |
| --- | --- | --- |
| "Autonomous AI SDR / BDR" | 11x, Artisan, Unify, Apollo | Crowded and discredited (see below) |
| "Agentic revenue", "context layer" | Attio, Common Room, Clay | Crowded |
| "Open-source Clay alternative" | Persana (closed), several small open-source repos | Contested, all low-maturity |
| MCP server | Apollo, Clay, Smartlead, Instantly | Table stakes, not a differentiator |
| **Cost shown before every run** | Nobody leads with it | **Open** |
| **Agent proposes, human approves every send** | Nobody leads with it | **Open** |
| **Compliance enforced in code** | Vendors sell deliverability, not consent | **Open** |
| **"Sell anything"** | Unclaimed; everyone frames around B2B outbound | **Open, but vague without proof** |
| **Open and self-hosted** | Only immature projects | **Open on credibility** |

The backlash against autonomous outbound is the tailwind:

- A former 11x employee told TechCrunch the company was "losing 70-80% of customers"; ZoomInfo said the product "performed significantly worse than our SDR employees" ([TechCrunch](https://techcrunch.com/2025/03/24/a16z-and-benchmark-backed-11x-has-been-claiming-customers-it-doesnt-have)).
- Jason Lemkin blocks several AI SDR emails a week: "There's no downside to blocking the mediocre ones" ([SaaStr](https://www.saastr.com/could-block-be-the-death-of-the-ai-sdr)).
- Clay's two-meter credit pricing draws "hidden cost" complaints ([Amplemarket](https://www.amplemarket.com/blog/how-much-does-clay-really-cost), a competitor's view).

The failure mode everyone hit is **autonomy plus volume**. SellAnything is built as the opposite: proposals, approval and a visible bill.

## Core story

> Selling anything is mostly working out who buys it, where they are and what to say, then paying for six tools to do it. OpenGTM is an open-source workspace where you describe what you sell and an agent drafts the plan: buyers, sources, signals and messages, each with its sources. You see the bill first, you approve every send, and the safety rules are enforced by the system, so it is safe to hand to an agent, on your server, with your keys.

## Taglines, ranked

1. **"Describe what you sell. Approve what it does. See the bill first."** Recommended headline. Each beat answers a known objection: vagueness, autonomy and cost.
2. **"OpenGTM: SellAnything. Open-source agents that find your first 50 buyers."** Use only alongside the signature demo, which proves it.
3. **"Self-hosted agentic selling for anything you can describe."** For r/selfhosted and technical listings.

Never use "Sell anything with AI" or "AI SDR". Both are mocked on Hacker News.

## The moat: what compounds

The code is AGPL and can be forked. What compounds is the commons around it and the trust it earns:

| Asset | How it compounds | Defensibility |
| --- | --- | --- |
| **Offer profile library** (`profiles/`): open, versioned descriptions of what is sold, buyer hypotheses, source recipes, signals, angles, objections and region notes | Every new kind of product someone sells adds a profile. The 50th profile makes the 51st faster. | Medium: the files can be forked, but the community, review and "known good" labels can't |
| **Compliance enforced in code**: jurisdiction gates, entity-type gate, approval queue, consent expiry, audit of every decision | Each rule makes the agent safer to delegate to | **Strongest**: spam-driven competitors won't copy it because it lowers their send volume |
| **Source connectors with a declared legal posture** | Each new vertical needs different public sources | Medium |
| **Cost to reach a qualified buyer, per offer type** (opt-in, anonymised) | Benchmarks only possible with many users | Weak until adoption |
| **Playbooks per seller type** | On-ramp and search traffic | Low alone |

## Messaging hierarchy

- **Headline:** Describe what you sell. Approve what it does. See the bill first.
- **Sub-headline:** An open-source, self-hosted workspace where an agent proposes your buyers, sources and messages, shows the cost before it spends anything, and waits for your approval before anything goes out.
- **Proof pillars:**
  1. **Bill first.** A cost range before every run and a per-run spend ceiling. True today, and the $10 default lands with PR #233.
  2. **Yours end to end.** Self-hosted, AGPL, bring your own keys, and every cell shows which provider filled it. True today.
  3. **Safe to hand to an agent.** An MCP server whose writes are off by default and capability-scoped (true today), plus an approval queue and region gates. **The approval queue and region gates aren't built yet. Don't claim them until they ship.**
- **Where it works / where it doesn't:** a short, honest box in the README. It works for companies and local businesses. It doesn't work for mass-consumer selling, which needs opt-in channels, not lead sourcing.

## Objections and answers

| Objection | Answer |
| --- | --- |
| "It's a spam cannon." | Every cold email waits for human approval. There's no cold SMS, no LinkedIn automation and no cold email to Germany or Austria. A suppression list is checked at send time, and the bill makes blasting visibly expensive. The demo shows a contact being blocked. |
| "Clay already does this." | Clay is closed, credit-metered and hosted by them. We're self-hosted, BYOK, show the cost before the run, and give agents a governed interface. If you want Clay's provider breadth, use Clay. |
| "AI SDRs failed." | They removed the human and sent at volume. We keep the human in the approval seat and use the agent for research and drafts. We promise no replies and no revenue. |
| "An LLM can't know who buys my thing." | Right, so it proposes hypotheses with sources and you edit them. The demo includes a case where it gets it wrong. |
| "GDPR and legal risk." | Business contact data is personal data, and the product treats it that way: public sources only, suppression, region gates and an audit log. This isn't legal advice; the sender stays responsible. |

## Signature demo: "Name a product. Get a plan, not a blast."

A 90-second recording, plus a script in the repo that anyone can rerun on their own keys:

1. Type one sentence, for example: "Scheduling software for independent physiotherapy clinics in the US."
2. The agent proposes a buyer profile, three source recipes, signals to watch and two message angles, each with sources.
3. The cost appears before anything runs: "First 50 companies: estimated $X to $Y, ceiling $10." You click approve.
4. 50 companies land in a workbook, with the provider shown on every cell.
5. Five drafts wait **for approval, not sent**. One German contact is blocked and the reason is shown. One contact is skipped by the suppression list.
6. End card: "Spent: $N. Sent: 0. Waiting for you: 5."

Run it twice, once for SaaS and once for physical goods or a local service, so "anything" has two data points. No email is sent in the demo. The rules require that a Show HN is genuinely runnable, so step 2 must ship before launch, not be mocked.

## What the product must become

What exists today (from reading the code):

- A strong enrichment engine: waterfalls, email find and verify, signals, Google Maps.
- Sending with suppression, send windows, caps and unsubscribe headers.
- An MCP server with 15 to 16 tools behind a capability-token write gate, with an audit row for every MCP write.

What's missing:

| Gap | Today | Size |
| --- | --- | --- |
| **Offer profile** (the SellAnything core) | ICP is a free-text field per run; lead scoring reads a hardcoded HR/staffing ICP (`internal/leadscore/icp.json`) | M |
| **Approval queue on every cold send** | `enroll_leads` over MCP needs only the write role, so an agent can start a sequence that sends with no per-send approval. **This contradicts our own rules and must be closed first.** | M |
| **Jurisdiction gate (DE/AT block, unknown means refuse)** | Not in code; `collect/geogate.go` filters for relevance, not legality | M |
| **Entity-type gate (UK sole traders)**, consent expiry timers | Not in code | M |
| **Reply classification** (interested, unsubscribe, out of office stops a sequence) | Bounces only | M |
| **Source catalog tagged by seller type and region**, plus a recommender | About 55 sources, skewed to India directories and software-review sites, untagged | M |
| **Streamable HTTP MCP transport** | SSE and stdio only | M |
| **MCP tools for offers, sourcing runs, drafts and approvals** | An agent can only drive the middle of the funnel | M |
| **Learning loop** (replies feed buyer profile, angles and source yield) | None | L |

### Offer profile (sketch)

- **Tables** (one goose migration, workspace-scoped with RLS, sqlc queries):
  - `offers`: name, kind (SaaS, software, digital, service, physical), description, price band, sales motion, allowed regions and channels, proof points with sources, and a claims allowlist.
  - `offer_icps`: versioned and derived by agent or human; firmographics, personas, disqualifiers, signals, recommended sources and score weights.
  - `offer_angles`: proposed by the agent, approved by a human before use.
  - A nullable `offer_id` on workbooks, sequences and drafts, so spend and results roll up per offer.
- **API:** `/api/offers`, plus `POST /api/offers/{id}/derive`, which runs through the spend ledger.
- **MCP tools:** `get_offer`, `propose_icp`, `recommend_sources`, `create_sourcing_run`, `list_pending_approvals`, `get_offer_results`.
- **UI:** onboarding opens with "What do you sell?", and an offer switcher sits in the header.

## Plan

### Days 0–30: a credible launch

- [ ] Merge #233 ($10 default spend ceiling)
- [ ] Approval queue: every cold send needs an approval id, and `enroll_leads` can no longer bypass it
- [ ] Jurisdiction resolver with a DE/AT hard block
- [ ] Offer profile v1: tables, manual edit, agent derivation; lead scoring reads the offer's buyer profile
- [ ] Streamable HTTP transport, plus MCP tools for offers, sourcing, drafts and approvals
- [ ] Reply classification that stops sequences and suppresses unsubscribes
- [ ] 5 to 10 seed offer profiles across SaaS, agency, local service and B2B physical goods
- [ ] Signature demo script and recording
- [ ] Ready-to-paste MCP configs for Claude, Cursor, VS Code, Windsurf and Codex, plus a `server.json` registry entry and `AGENTS.md`

Launch claim at day 30: **"Describe what you sell. Approve what it does. See the bill first."** with SellAnything labelled as a preview.

### Days 31–60

- [ ] Entity-type gate and consent expiry timers
- [ ] Source tags by seller type and region, plus the source recommender
- [ ] Enrichment recipes per offer; claims allowlist enforced in drafts
- [ ] Hand-off to a human with a lead brief; analytics per offer
- [ ] A public `profiles/` directory with a contribution guide (the commons starts here)

### Days 61–90

- [ ] Learning loop from replies
- [ ] Mailbox and domain health; a global ceiling that fails closed
- [ ] Buyer-side sources for physical goods (distributors, procurement)
- [ ] A compliance report export per offer

## Who it serves

| Seller | Day 30 | Day 90 |
| --- | --- | --- |
| B2B SaaS and software | Best fit | Yes |
| Agencies and services | Yes | Yes |
| Local services | Yes (Google Maps); the UK sole-trader gate matters most here | Yes |
| B2B physical goods | Partial | Yes, with buyer-side sources |
| Consumer products | No | No; needs opt-in channels, a different product |

## Decisions for the owner

1. **Headline:** "Describe what you sell. Approve what it does. See the bill first." with SellAnything as the product mode name. Or something else.
2. **Scope statement:** say publicly that consumer selling is out of scope. Recommended: yes.
3. **Launch timing:** launch now on the current wedge and ship SellAnything as a preview in about 30 days, or hold the launch until the day-30 items ship. Recommended: hold, because the approval gap contradicts the safety story.
4. **Start the day-30 build** with Sonnet agents, one PR per item, approval queue first.

## Sources

Competitor claims were checked on 2026-12-06. Pages marked as vendor opinion come from competitors.

- [Clay](https://www.clay.com) · [Apollo pricing](https://www.apollo.io/pricing) · [Apollo MCP](https://docs.apollo.io/docs/apollo-mcp.md) · [Unify](https://www.unifygtm.com) · [11x](https://www.11x.ai) · [Artisan](https://www.artisan.co) · [Instantly pricing](https://instantly.ai/pricing) · [Smartlead pricing](https://www.smartlead.ai/pricing) · [lemlist](https://www.lemlist.com) · [Common Room](https://www.commonroom.io) · [Attio](https://attio.com) · [Persana](https://www.persana.ai)
- [TechCrunch on 11x](https://techcrunch.com/2025/03/24/a16z-and-benchmark-backed-11x-has-been-claiming-customers-it-doesnt-have) · [SaaStr on blocking AI SDRs](https://www.saastr.com/could-block-be-the-death-of-the-ai-sdr) · [Amplemarket on Clay cost](https://www.amplemarket.com/blog/how-much-does-clay-really-cost) (vendor opinion) · [Pipe0 on open-source Clay alternatives](https://pipe0.com/blog/open-source-clay-alternative) (vendor opinion) · [Reply.io on Clay MCP](https://reply.io/blog/clay-mcp/)
- Open-source neighbours: [open-sdr](https://github.com/MatthewDailey/open-sdr) · [opensdr-mcp](https://mcpservers.org/servers/arif-js/opensdr-mcp) · [open-sales-stack](https://mcpservers.org/servers/ekas-io/open-sales-stack)
- Not verified: Hacker News and Reddit sentiment (only secondhand summaries were found), and whether Common Room, Unify, 11x, Artisan, lemlist or Persana ship MCP servers.
