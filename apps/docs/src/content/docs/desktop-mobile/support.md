---
title: Support matrices
description: What the OpenGTM desktop and mobile previews run on, what works offline, which providers work where, and which backend versions each client is checked against.
sidebar:
  order: 3
---

These tables describe the desktop and mobile previews as they are built from
the `main` branch. They are published with the
[desktop](https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Desktop&expanded=true)
and [mobile](https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Mobile&expanded=true)
downloads.

**Tested** means a check in the repository exercises it, and the row names that
check. **Untested** means there is no automated check and no recorded manual
test. An untested row may work. Nobody has shown that it does.

## Devices and operating systems

| Client | Release file | Requirement | Backend | Status |
| --- | --- | --- | --- | --- |
| Windows x64 | Setup executable, unsigned | WSL 2 for the local engine | Local engine or a server | The release workflow installs it on a clean Windows Server runner, runs the local engine and upgrades from 0.1.20. Windows 11, a reboot and the interactive installer are untested by automation. |
| Windows on Arm | None | | | No build. Running the x64 build under emulation is untested. |
| macOS, Apple silicon | ZIP, ad-hoc signed, not notarized | | Server only | Built by the release workflow. Launch and sign-in on a Mac are untested. The minimum macOS version is not established. |
| macOS, Intel | ZIP, ad-hoc signed, not notarized | | Server only | Built by the release workflow. Untested on a Mac. |
| Linux x64 | `.deb`, AppImage and `tar.gz` | Graphical session with GTK 3 | Server only | Built by the release workflow. Installation on a desktop distribution is untested by hand. |
| Linux on Arm | None | | | No build. |
| Android | APK signed with a development certificate, and an unsigned App Bundle | Android 7.0 (API 24) or later | Server only | Built for API 24 and later. Untested on physical devices. |
| iOS | Simulator build and unsigned Xcode archive | Xcode on a Mac. The project targets iOS 15.0. | Server only | Built by the release workflow. Device behaviour is untested. |
| Web browser | Served by your deployment | | That deployment | Covered by the web app's own test suite. |

The released downloads include the local engine on Windows x64 only. A Linux
build made from source with the engine archive can run it with Docker or Podman.
macOS has no local engine.

## Offline features

"Offline" applies to the Windows local engine with no network connection. The
macOS, Linux, Android and iOS clients need a reachable server for everything.

| Feature | Offline on the Windows local engine | Status |
| --- | --- | --- |
| First-run setup and sign-in | Yes | Tested: `smoke-offline.py` runs with networking disabled. |
| Create and read Company records | Yes | Tested: `smoke-offline.py`. |
| Assistant chat answered by the bundled model from saved company facts | Yes | Tested: `smoke-offline.py`. |
| Tool calls from the bundled model | Yes | Tested: `smoke-offline.py`. |
| Agent access over MCP: issue a credential, read a Company, revoke it | Yes | Tested: `smoke-offline.py`, through the engine's stdio MCP launcher. |
| Global 100 demo: install, its 100 company records, enrolling a person in the sequence | Yes | Tested: `smoke-global-demo.py` runs with networking disabled. Company marks are bundled. |
| Encrypted backup, and restore with jobs paused | Yes | Tested inside the engine: `smoke-offline.py`. The Windows command around it is untested by automation. |
| Engine upgrade from a newer package | Yes | Tested: `smoke-offline.py`, when the release bundle is mounted. |
| Import from a Compose server | Yes | Verified by hand on Windows, in an engine with no network. The scripted rehearsal has not completed a run. See [what has been verified](/desktop-mobile/migrate-from-compose/#what-has-been-verified). |
| CSV import, workbook editing and export | Expected: they use only the local database | Untested offline. |
| Installing from offline media | WSL 2 must already be enabled | Untested. |
| Website details, web research, sourcing, enrichment | No: they fetch from the internet | |
| Cloud model providers | No | |
| Sending outreach email | No: needs SMTP and a public HTTPS origin for unsubscribe links | |

The bundled model is Qwen2.5-0.5B-Instruct running on llama.cpp. It is small:
suitable for short answers over saved facts, not for long research.

## Providers and agent clients

| Provider or client | Windows local engine | Server backend (any client) | Status |
| --- | --- | --- | --- |
| Bundled local model | Default model provider, no key, offline | Not included | Tested on the local engine: `smoke-offline.py`. |
| Cloud model providers (keys in **Settings → AI Providers**) | Needs internet and your key | Needs internet and your key | Untested on the local engine. It runs the same backend code as a server. |
| Another OpenAI-compatible endpoint | The engine points this provider at the bundled model | Configurable on the server | Pointing the local engine at another endpoint is untested. |
| Enrichment, search and scraping providers | Needs internet and your keys | Needs internet and your keys | Untested on the local engine. |
| Built-in browser service | Included. Needs internet to reach sites. | Included | Untested on the local engine beyond start-up. |
| Email delivery (SMTP) | Off by default. Needs a public HTTPS origin in `outreach-origin` and SMTP settings. | Needs `AUTOMATIONS_ENABLED` and `OUTREACH_PUBLIC_BASE_URL` | Tested against a temporary mailbox inside an isolated container: `smoke-global-demo.py`. Delivery through a real mail provider is untested. |
| Secrets in HashiCorp Vault (`SECRETS_PROVIDER=vault_transit`) | Not supported | Supported | |
| MCP clients: Claude Code, Codex, Cursor, VS Code | The app generates each client's configuration for the bundled CLI | The same, with a remote CLI profile | Tested: the generated configurations (`test-agent-config.mjs`) and the MCP launcher with raw JSON-RPC (`smoke-offline.py`). A live session in each client is untested. |
| `opengtm agent claude` adapter | Needs a separately installed, signed-in Claude CLI | The same | Untested by automation. |

Provider behaviour itself is documented in [Enrichment providers](/guides/providers/)
and [LLM providers](/guides/llm-providers/).

## Backend versions

The clients do not check the backend's version. When you enter a server
address, the app requests `/auth/setup/status` and accepts the server if the
reply is an OpenGTM setup status. A backend that is older or newer than the app
is not detected: a missing or changed API surfaces as an error in the screen
that uses it. No compatibility window has been published yet.

| Client | Backend | Status |
| --- | --- | --- |
| Windows desktop, **This computer** | The engine bundled in the same installer | Tested. This is the pairing every local-engine check uses. |
| Windows desktop, after installing a newer release | The existing local engine, upgraded on next start | Tested inside the engine: `smoke-offline.py`. The schema is migrated forward. The engine refuses a package older than the one installed. |
| Any desktop, **Install on a server via SSH** | The backend sources bundled in the same desktop release | The SSH transport is tested against a mock server (`test-remote-install.mjs`). An installation on a real host has no automated check. |
| Desktop or mobile | A Compose server built from the same commit as the app | The desktop reaches setup and sign-in on a local and a remote backend (`smoke-desktop.cjs`). Mobile is untested. |
| Desktop or mobile | A Compose server on an older or newer commit of `main` | Untested. |
| Desktop or mobile | The `v3.0.0` release (Python backend) | Untested. |

Moving data between backends has its own rules:

| From | To | Rule |
| --- | --- | --- |
| Desktop backup (`.ogtm`) | A new Windows x64 local engine | Requires an empty engine. The backup holds a PostgreSQL 16 data directory. |
| Compose server backup (`pg_dump -Fc`) | A new Windows x64 local engine | The server's schema version must not be newer than the desktop engine's. An older schema is upgraded during the import. See [Move a Compose installation into Desktop](/desktop-mobile/migrate-from-compose/). |
| `v3.0.0` (Python) database | A local engine | Refused. [Upgrade the server](/self-hosting/migrations/) to the Go runtime first. |
| Local engine | A Compose server | No tool exists. |
