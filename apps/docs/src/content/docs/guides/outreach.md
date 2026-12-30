---
title: Email outreach
description: Multi-step SMTP sequences with rate limits, suppression, one-click unsubscribe, bounce and complaint handling, and evidence-grounded drafts.
sidebar:
  order: 6
---

Outreach sends from **your** SMTP account. OpenGTM adds sequencing, per-lead
state, send windows, suppression, unsubscribe links, and a circuit breaker
that pauses a sequence before your domain reputation suffers.

## Sequences

A sequence is a list of steps, each with a subject, HTML body and delay:

```json
{
  "name": "Founder intro",
  "steps": [
    { "step_number": 1, "subject": "Quick question about {Company}", "body_html": "…", "delay_hours": 0 },
    { "step_number": 2, "subject": "Re: quick question", "body_html": "…", "delay_hours": 72 }
  ],
  "daily_limit": 50,
  "send_window_start": 9,
  "send_window_end": 18,
  "send_window_tz": "Asia/Kolkata",
  "consent_basis": "legitimate interest — B2B"
}
```

| Endpoint | Role |
|---|---|
| `GET/POST /api/outreach/sequences` | member / admin |
| `GET/PUT/DELETE /api/outreach/sequences/{id}` | member / admin |
| `POST /api/outreach/sequences/{id}/start`, `/pause` | admin |
| `POST /api/outreach/sequences/{id}/enroll` with `{lead_ids, consent_source}` | admin |
| `POST /api/outreach/sequences/{id}/execute` | admin (run a tick now) |
| `GET /api/outreach/sequences/{id}/stats`, `/sends` | member |

## SMTP

`PUT /api/outreach/smtp/config` stores per-workspace `smtp_host`, `smtp_port`,
`smtp_email`, `smtp_password`, `smtp_from_name`, `smtp_max_per_hour` and
`smtp_use_tls` (encrypted). `POST /api/outreach/smtp/test` sends a test
message; `GET /api/outreach/smtp/status` reports connectivity.

## Sending and safety

- A ticker runs every `OUTREACH_TICK_INTERVAL` seconds (900) and enqueues at
  most `OUTREACH_TICK_MAX_ENQUEUE` sends (200) per tick onto the durable queue.
- Every message carries a one-click unsubscribe link signed with an HMAC token
  valid for `OUTREACH_UNSUB_TTL_DAYS` (90), built from
  `OUTREACH_PUBLIC_BASE_URL`. The public unsubscribe endpoints are rate
  limited.
- Suppressions (`/api/outreach/suppressions`) are checked at enrol and send
  time.
- Circuit breaker: once a sequence has sent at least 20 messages, a bounce rate
  above 5% or a complaint rate above 0.3% pauses it automatically.
- Soft bounces suppress and terminate an enrollment after 3 occurrences.

## Human approval and the Germany/Austria block

Two checks sit in code on the send path. They apply to everything that sends:
sequences, the MCP `send_email` and `enroll_leads` tools, and the automation
actions. An agent cannot skip them, because they run in the server and again in
the worker just before the message goes out.

**Every cold send needs a person to approve it.** When a send is due (or an
agent enrols a lead), OpenGTM does not send. It files a pending approval
instead. An admin reviews it and approves or rejects it. Approving is what
queues the message. If the message, the recipient or the sequence step changes
after approval, the approval is withdrawn and the send waits for a new one.

| Endpoint | Role |
|---|---|
| `GET /api/outreach/send-approvals?status=pending` | member (also `approved`, `rejected`, `blocked`) |
| `POST /api/outreach/send-approvals/{id}/approve`, `/reject` with optional `{note}` | admin |
| `GET/PUT /api/outreach/send-settings` with `{auto_approve_warm}` | member / admin |

**Warm follow-ups can be auto-approved, if you choose.** The setting
`auto_approve_warm` is off by default. When on, a follow-up step is approved
automatically only if an earlier step to the same person in the same enrolment
was already sent. A first message to anyone is never auto-approved, and neither
is an ad-hoc `send_email`.

**Germany and Austria are refused, with no override.** OpenGTM works out the
recipient's country from the email domain (`.de`, `.at`), the company's country
field and the lead's location text. If any of them points to Germany or Austria,
the send is blocked and the approval shows the reason, for example
`blocked: DE, consent required (UWG §7)`. There is no setting or role that lifts
it, and approving a blocked send does nothing. Drafts for those recipients are
refused when they are created. If no country can be found, the send is allowed
but marked "country unknown" so you can check it during approval.

Each decision (request, approve, reject, auto-approve, block) is written to the
governance audit log with the approver's user id and time.

## Bounces and complaints

Two ingestion paths, both idempotent:

- **Provider webhook**: `POST /api/outreach/webhooks/bounce`, authenticated
  with `OUTREACH_BOUNCE_WEBHOOK_SECRET`; the workspace is derived from the
  verified payload only.
- **IMAP polling**: with BYO SMTP, delivery status notifications (RFC 3464)
  and feedback-loop complaints arrive as ordinary mail. Enable
  `OUTREACH_INBOUND_POLL_ENABLED=1` and configure the workspace mailbox;
  messages are matched back to the originating send by Message-ID.

## Reply handling

When IMAP polling is on, replies to your sequence emails are matched to the
send they answer (by the `In-Reply-To` / `References` Message-ID) and sorted
into one class using fixed rules, with no model call:

| Class | Typical signal | What happens |
|---|---|---|
| `unsubscribe` | "unsubscribe", "remove me", "stop", "take me off", and equivalents in Spanish, French, German, Portuguese, Italian, Dutch and Swedish | Sequence stops, and both the address you wrote to and the address that replied are added to the suppression list as a locked opt-out |
| `wrong_person` | "wrong person", "no longer works here" | Sequence stops |
| `not_now` | "not now", "circle back next quarter" | Sequence stops |
| `interested` | "sounds good", "send pricing", "book a call" | Sequence stops |
| `out_of_office` | `Auto-Submitted`, `X-Autoreply` or `Precedence: auto_reply` headers, or an "out of office" style subject | Sequence keeps going, but the contact's next step is pushed back 3 days (never earlier). Not counted as a reply |
| `other` | anything else, including "not interested" | Sequence stops |

Any human reply stops every pending step for that contact (the same
enrollment, lead or address). The send is marked `replied` and shows up as a
reply in the lead timeline and sequence stats. An unsubscribe check beats every
other rule, so "wrong person, remove me" is treated as an unsubscribe. Only the
new text of a reply is read: quoted text and the original message are ignored.

Each reply is recorded once in the inbound ledger (kind `reply_<class>`, with the
rule that fired), and processing the same message twice changes nothing.
Replies that do not cite one of your sends are never acted on.

## Evidence-grounded drafts

Chat's `draft_grounded_outreach` action writes a draft for one exact saved
contact, with each sentence tied to evidence from the account's saved sources.
Drafts are inspected at `GET /api/outreach/drafts` and
`GET /api/outreach/drafts/{id}?include_evidence=true`; they include the
recipient's contact status, whether the address is a generic inbox or role
address, and the sentence-level evidence. **There is no send endpoint for
drafts.** Sending remains an explicit sequence action by an admin.

## MCP and automations

The MCP `send_email` and `enroll_leads` tools need the `outreach:send` and
`sequences:enroll` capabilities respectively; `send_email` is admin-only and
goes through the same suppression, rate-limit and circuit-breaker path. Neither
tool sends on its own: `enroll_leads` files pending approvals and `send_email`
answers `skipped` with `skip_reason: approval_pending` until a person approves
it (see above). The
legacy `sequencer` and `send_email` automation actions are disabled unless
`AUTOMATIONS_ALLOW_LEGACY_OUTREACH=1`.
