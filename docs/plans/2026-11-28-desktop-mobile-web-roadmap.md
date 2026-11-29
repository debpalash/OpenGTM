# OpenGTM Desktop, Mobile, Web, and Cloud

Final roadmap draft · 28 November 2026 · Proposed delivery order

## Product promise

Install OpenGTM Desktop and run the complete UI and backend on your computer. Use the same desktop app to open a team server or OpenGTM Cloud. On iOS and Android, sign in to Cloud, enter your own server URL, or pair with a reachable desktop. A self-hosted user needs an account only on their chosen server. The web workbench remains a first-class client throughout.

A representative journey starts with a company CSV. An operator previews the import in the existing web workbench, assigns workbook research from desktop, closes the window while the job runs, and reviews a proposed change and its source on a phone. A scoped MCP client can read the accepted Company fact from that workspace. In a separate local workspace, the same operator can do an offline import and review without contacting Cloud.

## Interface direction

**Product goal.** Make daily work feel calm and predictable across web, desktop, and mobile. Judge the experience by following one account from sign-in to a saved outreach draft.

- People can see which server they are signing into and reach their company list directly from the demo.
- The company’s sources stay within reach while researching or editing. Returning from chat restores the same company and list filters.
- The message gets the most space in the draft editor. Delivery settings expand on demand. Saving, revising, enrolling, and activating are distinct actions.
- At phone width, form fields and primary actions fit the viewport. At desktop width, dense data can use the available space while reading and writing areas keep a comfortable line length. Check focus, touch targets, and contrast in both themes.

Use OpenBot as the primary reference for most **app-level interactions**. Its persistent workspaces, resumable queues, per-agent sessions, shared files, and visible task ownership translate naturally to long-running research. OpenGTM owns the visual implementation, terminology, copy, icons, and assets. The reference repository publishes PolyForm Noncommercial terms and lists a separate commercial licensing contact. Direct reuse of upstream materials would require a separate rights decision for our distribution. [OpenBot product reference](https://github.com/nightly-labs/openbot#what-works) · [License](https://github.com/nightly-labs/openbot/blob/main/LICENSE) · [Notice](https://github.com/nightly-labs/openbot/blob/main/NOTICE)

| Surface | Proposed OpenGTM behavior | Existing site foundation |
| --- | --- | --- |
| Navigation | A persistent sidebar groups pinned workspaces, workbook destinations, agents, and recent runs. Show connection and workspace together. Desktop can open two connections in separate windows. | Evolve the app sidebar, command navigation, deep links, and keyboard shortcuts. |
| Main work area | Give the selected workbook or record the most room. Open an adjacent inspector for evidence, agent discussion, and proposed edits. Let the operator collapse it for dense work. | Keep the grid, saved column layouts, Company and Person inspectors, and provenance model. |
| Agents and activity | Show task owner, execution location, queued items, progress, artifacts, and a route back to affected rows. Offer cancel or retry according to job state. | Extend existing jobs and receipts. An agent's proposed fact enters the existing observation and review flow. |
| Mobile | Use a short workspace list, workbook summaries, full-screen record details, and a review queue. A reviewer can compare an accepted value, a proposed value, and its source with one hand. | Share record components, field semantics, permission checks, and status labels. Provide a touch layout for detailed workbook access. |
| Website | Introduce shared colors, typography roles, spacing, focus states, and activity components incrementally. Publish updated screenshots and install links when releases exist. | Preserve public links, authenticated routes, import mapping, saved views, and the site's OpenGTM identity. |

Start in the existing [React design system](../../apps/web/src/design-system/) and [app shell](../../apps/web/src/components/app-shell/). Use its preview gallery to review each change against the [workbench specification](../specs/dashboard-ui-ux-transformation.md) and [existing accessibility and density checks](../testing/dashboard-workbench/README.md). The design deliverable is an annotated set of first launch, connection picker, workbook, inspector, and run review screens at desktop and phone sizes, including offline, empty, loading, and failed states.

## Runtime and connection model

| Target | Delivery | Backend choices |
| --- | --- | --- |
| Web | Existing React/Vite client served by the deployment | Its deployment, including self-hosted and Cloud |
| Windows, macOS, Linux | Electron with the packaged React UI and a separately versioned engine | This computer, development checkout, self-hosted server, Cloud |
| iOS and Android | Capacitor with bundled React assets, native sign-in callbacks, secure storage, file import, and deep links | Self-hosted server, paired desktop, Cloud |
| CLI and MCP | Distributable CLI with structured output, a stdio MCP launcher, and authenticated HTTP integration | An explicitly named profile for local, self-hosted, or Cloud |

**Local engine.** Bundle the Go API, worker, scheduler, migrations, PostgreSQL, Redis, browser service, and required routing. Give each install private data, credentials, ports, logs, and backup controls. The engine can outlive a window and start headless for CLI use. Remote-only sessions can open with the engine stopped. The current [Compose definition](../../docker-compose.yml) is the parity checklist. For Windows, prototype an app-managed Linux runtime first. Measure cold start, disk use, idle memory, and upgrade size on a clean machine. Verify offline installation, required OS features, administrator prompts, and reboot behavior before choosing a packaging path or promising zero prerequisites. Qualify the runtime separately on macOS and Linux.

**Connections.** Give each server a stable identity, capability/version response, and revocable device sessions. Key credentials, caches, deep links, in-flight requests, event subscriptions, and pending writes by server, account, and workspace. Route sign-in, file transfer, REST, SSE, and WebSocket traffic through this layer. Serve packaged UI assets locally. A remote server supplies data through the API and has no access to Electron's privileged process. Preserve the existing same-origin browser sign-in flow.

**Mobile pairing and offline use.** Pair through a short-lived QR challenge approved on the desktop. Show the address and whether it is reachable on the LAN or private network. Store secrets in the OS credential store. Offline, show the last refresh and allow drafts on selected records. On reconnect, verify identity and record version before applying edits. Keep outreach sends and other external actions explicit and online. Provide device revocation and local cache removal at sign-out. Public relay or remote-access hosting is a later, opt-in service.

**Local AI and connected services.** A full offline AI edition needs a redistributable inference runtime and model weights available at install. Also support an existing local compatible endpoint. Publish which tasks run offline, which use installed agent credentials, and which require network providers. Live research, cloud models, and message delivery have distinct connectivity requirements. [Existing local model support](../guides/local-openai-compatible-llm.md)

**Agents in both directions.** External agents use workspace-scoped MCP tools or the JSON CLI. Inside OpenGTM, users can delegate to supported provider CLIs, compatible agent-protocol adapters, or a local model. Start with one installed CLI and one offline model. Publish a tested compatibility matrix for discovery, authentication, streaming, cancellation, files, and session resume. Add more adapters from demand. A local agent can access a remote workspace through a credential issued for that workspace. Record where execution occurs and what data the user sends there.

## Delivery roadmap

Phases have exit criteria. Calendar commitments follow the runtime prototype and a staffing decision. Mobile client development can begin against self-hosted servers while Cloud is being built.

| Phase | Deliverables | Exit criteria |
| --- | --- | --- |
| 1 · Design and feasibility | Inventory existing routes and components. Produce the annotated screens. Prototype a full offline Windows engine and test packaged-client sign-in to two independent servers. | Demonstrate import, enrichment job execution against a local fixture, and recovery after restart. Record machine prerequisites, package footprint, and portability issues. Review the screens beside today's website. |
| 2 · Shared UI and connection foundation | Implement connection profiles, API capability discovery, per-profile auth, request routing, and shared design tokens. Roll out the new shell to one existing web workflow before expanding it. | Switch between two servers containing identical workspace IDs without crossing sessions, caches, drafts, or events. Existing web URLs, keyboard navigation, imports, and saved workbook layouts pass regression checks. |
| 3 · Windows desktop beta | Deliver a signed installer, private engine lifecycle, migrations, logs, backup/restore, headless start, and remote-only mode. Port the remaining workbench routes into the shared shell. | On clean Windows, install from offline media, create a workspace, import and export records, restart, and restore a backup. With the local engine stopped, complete the same online workflow against a remote deployment. |
| 4 · Agents, CLI, and offline AI | Ship scoped agent credentials, profile-pinned CLI and MCP, the first provider adapter, persistent task history, reviewable changes, and the offline model bundle. Validate MCP transports against supported clients. | A bundled model proposes a sourced workbook edit offline. An external MCP client reads the accepted result. Switching the desktop window to another profile leaves the ongoing agent job pinned. Revoking its credential blocks further access. |
| 5 · Cloud and self-hosted interoperability | Operate the existing backend contract as a hosted service. Deliver account onboarding, tenant isolation, upgrades, support diagnostics, backups, restore drills, and an advertised client/server support window. Publish self-hosted connection instructions. | Desktop, web, CLI, and MCP complete the same reference workflow on Cloud and self-hosted. Verify tenant isolation, per-device revocation, and recovery from an interrupted upgrade. Self-hosted sign-in works with Cloud unreachable. |
| 6 · iOS and Android | Release the connection picker, desktop pairing, sign-in, workbook and record browsing, file import, run monitoring, draft review, and reconnect handling. Add opt-in notifications where the backend supports them. | On physical iOS and Android devices, review a desktop-started job, lose connectivity, resume a draft, resolve a conflicting edit, and switch accounts. Verify that work continues on the backend while the phone is asleep. |
| 7 · Desktop platform expansion and general release | Qualify full local and remote modes on macOS and Linux. Ship signed or verifiable releases, platform-appropriate updates, recovery instructions, migration from an existing Compose installation, and the final website rollout. | Restore a copy of an existing deployment into Desktop, validate records and history, and exercise update failure recovery. Publish the device, OS, offline-feature, provider, and backend-version support matrices alongside downloads. |

## Release decisions and ownership

| Workstream | Owns | Decision required |
| --- | --- | --- |
| Product and design | Reference inventory, OpenGTM components, mobile workflows, web continuity | Approve the five-screen prototype before applying the shell across routes. |
| Desktop and runtime | Installers, service supervision, data portability, updates | Choose runtime per OS from clean-machine evidence. Define whether optional offline AI ships in the base installer or a separate full bundle. |
| Backend and integrations | Connection contract, auth, jobs, MCP, CLI, provider adapters | Establish client compatibility policy, initial adapter list, and credential scopes. |
| Mobile | Native integrations, device pairing, offline drafts | Define cache limits, supported OS versions, and conflict handling on real devices. |
| Cloud and release engineering | Hosted operation, isolation, observability, backups, signing, release automation | Set service and restore objectives, beta cohort, staffing, and dates before public launch. |

The first review should put a working Windows installation, two isolated server connections, and the five-screen design prototype in front of the team. Those artifacts settle the costliest product decisions while the existing web application continues shipping.
