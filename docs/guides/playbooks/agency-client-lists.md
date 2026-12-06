# Agency: lead lists for each client

**For:** an agency or freelancer who builds prospect lists for several clients and
needs them kept apart, with an audit trail.
**Outcome:** one workspace per client, each with its own keys, workbooks, spend
ceiling and exports. Read the [shared setup and compliance notes](README.md) first.

## Steps

1. **One workspace per client.** Open **Admin, Workspaces** and create a workspace
   for each client. Records, keys and outreach settings are scoped per workspace
   (forced row-level security in PostgreSQL). Switch with the workspace picker.
2. **Add teammates with a role.** In **Settings, Governance**, add an existing user
   as Viewer, Member, Editor or Admin, and override individual capabilities
   (Allow or Deny) where a contractor needs less.
3. **Use the client's own keys when they pay for data.** Put them under **Settings,
   Enrichment** inside that client's workspace so spend stays attributable.
4. **Build from a template.** **Templates, Use template**: `it-services-india-directory`,
   `india-startup-market-map`, `saas-buyers-review-sites`, `d2c-brands-shopify`,
   `hiring-signals-radar` and others cover common list types (19 recipes).
5. **Import the client's existing list.** On **Companies** use import to bring in
   a CSV; a Clay export is detected and mapped, and the preview keeps import and
   enrichment as separate actions.
6. **Set a ceiling per workbook** in **Source Engine, Budget** and agree it with
   the client before you run.
7. **Deliver.** Options: add an **Output** column (webhook, HubSpot, Salesforce,
   Google Sheets, Airtable, Instantly, Smartlead), save an **Audience** and route
   it to a destination, or export the workbook as CSV. Use the **Settings, Governance**
   audit log to show what changed and who changed it.

## Providers

Same as the [B2B SaaS playbook](b2b-saas-outbound.md#providers). Credentials for
Sheets, HubSpot, Airtable and sequencers live in **Settings, Integrations** per
workspace.

## Expected cost behavior

Estimates and ceilings are per workbook, so they map one-to-one to a client
engagement. Free providers cost $0; paid lookups use the client's key at the
vendor's price. OpenGTM has billing off by default and does not invoice your
clients; pass costs through however your contract says.

## Compliance notes

- You are usually a **processor** for the client and they are the **controller**:
  agree that in writing, and agree who sends the outreach and from which domain.
- Do not mix one client's list into another's workspace.
- Do not use public-profile or login-gated scraping to build lists, and do not
  buy lead data without understanding that you then become a controller for it.
- Honor deletion requests across the client's workspace and its suppression list.
- Public multi-tenant hosting is not the supported deployment: run one install you
  control, with workspaces for your own clients.
