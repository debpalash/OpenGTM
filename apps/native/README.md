# OpenGTM desktop and mobile

The Electron desktop app and Capacitor mobile apps ship the OpenGTM React workbench. Each connection opens one backend. A Windows desktop window can run the bundled backend or connect to a server. Android and iOS use a reachable HTTPS server.

## Downloads

Get the [desktop preview](https://github.com/debpalash/OpenGTM/releases/tag/desktop-v0.1.20) or [mobile preview](https://github.com/debpalash/OpenGTM/releases/tag/mobile-v0.1.20). Each release lists its artifacts, signing status and SHA-256 checksums.

| Client | Install and open |
| --- | --- |
| Windows x64 | Run the setup executable. For a local workspace, enable WSL 2 first. |
| Apple silicon Mac | Extract the ZIP and move OpenGTM to Applications. This developer preview is unnotarized. |
| Linux x64 | Extract the tarball and run the desktop executable from the extracted directory. |
| Android 7.0+ | Download the APK from the mobile release and open it on your phone to install. |
| iOS Simulator | Extract the ZIP on a Mac, boot an iOS simulator in Xcode, then run `xcrun simctl install booted /path/to/App.app`. For an iPhone, build the App scheme in Xcode using your signing team. |

macOS, Linux and mobile clients connect to your OpenGTM HTTPS server. Windows also includes the local engine.

## Start on Windows

1. Run the Windows x64 installer from the desktop release. The preview installer is unsigned. The **This computer** backend requires WSL 2.
2. Open **OpenGTM → This computer**. On first use the app verifies the bundled archive and imports the private `OpenGTM-Desktop` WSL distribution. Allow space for both the installer and the expanded distribution. The end-user machine needs neither Docker nor a separately installed database, model, or language runtime.
3. Create your administrator and workspace. **This computer** handles first-run authorization inside the local engine. The local API listens on `127.0.0.1:43123`.
4. Use **Workspace → New connection window** to open another server. Each window has its own login session and destination. Closing the UI leaves jobs running. **Workspace → Stop local engine** drains the instance.

Click the OpenGTM icon in the Windows notification area to bring your workspace forward. In the workspace menu (…), enable **Keep in taskbar tray on close** to hide the final window and reopen it from the icon. Right-click the icon for a new connection window or **Quit**.

The distribution contains the Go API, worker, scheduler, MCP server, PostgreSQL 16, Redis, browser service and llama.cpp with Qwen2.5-0.5B-Instruct. The bundled model supports local inference. Activities that fetch websites, send messages or call external providers still require their respective services and credentials. Workspace data is in `/var/lib/opengtm-desktop` inside the distribution. Startup logs are under `%LOCALAPPDATA%\OpenGTM`.

The Windows build was verified with a fresh install. During a development upgrade on this machine, NSIS returned error 2 when replacing the previous program files. Moving the previous program directory aside and installing again succeeded with the existing WSL workspace.

## Quick chat in development builds

While signed in, open the chat bubble to ask a question from the current page. In a company record, **Ask Assistant** prepares first-call questions using saved company facts, with public sources and research dates when available. Edit the prompt and choose **Send** when ready. Select the company name to reopen its record, press **Escape** to minimize chat, or choose **Open full assistant** to continue in the same conversation.

On desktop, choose **Quick chat** from the Workspace menu or the tray. Enable **Global quick chat shortcut** in the Workspace menu to summon it from another app with **Ctrl+Shift+Space** (**⌘⇧Space** on macOS). In the browser, the same shortcut works while OpenGTM has focus.

## Connect a desktop or phone

Enter the origin of the server, for example `https://gtm.example.org`, then sign in with an account on that server. Browser-based self-hosting instructions are in the [repository guide](../../README.md#run-it). If the backend restricts CORS, include the origins you support in its comma-separated `CORS_ORIGINS`, alongside the website origin. Desktop uses `opengtm-app://workspace`, Android uses `https://localhost`, and iOS uses `capacitor://localhost`. The reverse proxy must pass API requests, events and WebSocket upgrades.

The phone must be able to reach the server by its HTTPS hostname. Loopback on a phone refers to the phone itself. To offer a hosted account entry, set `VITE_OPENGTM_CLOUD_URL` to your deployed OpenGTM HTTPS origin **when building the UI**. The service operator supplies the deployment, domain and accounts.

The phone app reopens the server you last connected to and keeps you signed in after the app is closed or the phone has been asleep. Your session is kept in the iOS Keychain or in Android Keystore-encrypted storage, one entry per server, and is never synced to another device. It lasts as long as you open the app within the server's refresh-token lifetime (`REFRESH_TOKEN_EXPIRE_MINUTES`, 14 days by default). When you return to the app it renews the session, reconnects live updates and reloads the page you were on.

**Sign out** removes the stored session and stays on the same server. **Switch server** also forgets the server, so reconnecting to it asks for your password again. iOS keeps Keychain items when an app is deleted. Sign out before removing the app from a device you share.

## Lose the connection in development builds

When the server cannot be reached, a line under the toolbar says so and shows when the data on screen was last refreshed. The open workspace keeps showing what it had loaded. Desktop and mobile also keep the last-loaded companies, people, outreach sequences and runs on the device for the signed-in account and workspace: at most about 4 MB per workspace, for three workspaces and seven days. Signing out removes them.

In a draft sequence, **Edit draft** stores your unsaved edits on the device as you type, in the browser as well. They are still there after a reload or after the app is closed. **Save changes** needs a connection. It first confirms your account and the draft's latest version. If a teammate changed the draft meanwhile, both versions are shown and you choose **Save my draft**, **Use workspace version** or **Copy my text**. Activating, sending and enrolling stay unavailable until you are back online. Signing out asks before removing unsaved drafts.

Opening the phone app with no connection reopens the server and workspace you last used from the data kept on the device, under the same line. When the server answers again, the app confirms your session before anything is saved. If the session was ended meanwhile, you return to sign-in and the kept data is removed. Without a connection, kept data is shown for at most seven days after it was last loaded and never past the end of your session. On a phone, **Switch server** removes the kept data as **Sign out** does and asks first if there are unsaved drafts.

## Install a Linux server from desktop

1. Choose **Workspace → New connection window → Install on a server via SSH**. Enter the SSH host, port, username and the workspace HTTPS URL. Choose a password or select a private key file. Encrypted private keys accept a passphrase.
2. The server needs Bash, Git, curl, standard Linux utilities, a running Docker daemon with Compose v2, and internet access to build dependencies. The SSH account needs Docker access. For **Set up with Caddy**, point the domain at this server and allow inbound TCP ports 80 and 443. For **Use my reverse proxy**, route the workspace origin to `127.0.0.1:3000`.
3. Compare the SSH fingerprint with your provider’s console and approve the installation. The desktop saves the approved host fingerprint. SSH credentials are used in memory. The desktop transfers the bundled backend sources, generates the server configuration, starts Compose and checks the backend.
4. Open **First admin setup token** if shown, then **Open workspace** to set up your account. The same HTTPS URL works in the browser and mobile clients.

The files live under `~/opengtm-desktop-server/app` and Docker uses the project name `opengtm_ssh`. Rerun the same installer and settings to retry an interrupted installation. Run `docker compose ps` in that directory to inspect it. Installer output is in `~/opengtm-desktop-server/install.log`. For a missing first-run token, check `docker compose logs api-go` on the server. A different package or origin requires a separately planned upgrade. For development, run `npm run build:server` before exercising desktop SSH installs.

## Try the Global 100 demo

On **Overview**, select **Install Global 100 demo**. Open **Global 100 account research** for the ranked list, or **Records → Companies** for the company websites. The snapshot uses the first 100 companies in the [2026 Fortune Global 500 by revenue](https://fortune.com/ranking/global500/2026/). Each record includes a link to its source profile. **Remove demo workspace** on its Overview deletes the workspace and its edits. Reinstalling creates a fresh copy.

Choose **Update demo profiles** to fill missing research in an existing demo. In **Companies**, open Amazon, Walmart, Apple, Alphabet or Microsoft for a sourced brief. **Find contacts** opens role discovery. In the published preview, **Outreach brief → Review sequence** opens an editable opt-in sequence. In development builds, **Draft outreach** is on the company overview and also works for companies without a brief. Saving creates a draft with zero recipients. Company marks are bundled for offline use. **Website details** shows the latest readable page. **Domain registration and DNS** shows observed nameservers and dated registry information where available.

**Engage → Outreach → Account research introduction** contains an initial email and a follow-up after 72 hours. Enrollment starts empty. To try your own inbox, add a person with that address and their company, use **Verify email** on the person’s record, select the person in **Records → People**, and enroll them in the sequence. Supply the consent source. Set the sender, password and mailing address in **Settings → Email**, then start the sequence and check its sends log.

For external delivery the server operator must enable `AUTOMATIONS_ENABLED=true` on the API and worker and configure `OUTREACH_PUBLIC_BASE_URL` on the services. The public HTTPS origin must route the unsubscribe endpoint to the same backend. For a managed Windows engine, put that origin on one line in `/var/lib/opengtm-desktop/outreach-origin` in its private WSL distribution, then stop and start the engine. This opts the instance into automations. The ordinary local demo runs without SMTP or a public server.

To rehearse delivery in development, run the following from the repository root after building the desktop runtime. The smoke test creates a temporary TLS mailbox in the isolated container and checks the delivered message, send receipt and one-click unsubscribe.

```powershell
docker run --rm --network none --mount "type=bind,source=$((Resolve-Path apps/native/scripts/smoke-global-demo.py).Path),target=/qa.py,readonly" --entrypoint /usr/local/bin/python opengtm-desktop-runtime:local /qa.py
```

## Connect an agent

In **Settings → Agents → Agent access**, a workspace administrator can create a 30-day credential for reading accepted Company fields, copy it once, and revoke it. Supply the credential through the `OPENGTM_MCP_TOKEN` environment variable of the client process. Under **Connect a client**, copy the configuration for Claude Code, Codex, Cursor, or VS Code, or choose **Terminal** to list the available tools. Each configuration refers to the environment variable by name. The managed Windows engine uses the local profile. For a remote server, confirm its MCP gateway URL with the administrator.

The Windows CLI ships at `resources\engine\opengtm.exe` inside the installation. The following examples assume its directory is on your shell's path. Developers can also run `node apps/native/cli.mjs` from the repository root.

```powershell
opengtm --profile local tools
opengtm --profile local agent-config
opengtm --profile local mcp
opengtm profile add team https://gtm.example.org/mcp
opengtm --profile team agent-config
opengtm --endpoint https://gtm.example.org/mcp agent-config codex
```

To try a read, open a company in the same workspace, choose **Copy company ID**, and ask your connected client to call `get_company` with that `company_id`. The response includes the shared record version and its saved fields, including source URLs when available. The optional `opengtm --profile local agent claude "Read Company ID …"` adapter requires a separately installed and authenticated Claude CLI.

For a remote CLI profile, start the optional authenticated MCP endpoint on your self-hosted server from the repository root.

```sh
docker compose -f docker-compose.yml -f docker-compose.agent.yml --profile mcp up -d --build mcp
```

Configure your HTTPS reverse proxy to route `/mcp` to `http://127.0.0.1:43130/message` and forward the Authorization header. This port is loopback-only by default. Use the server's ordinary origin in the app and the full MCP endpoint in the CLI profile.

## Back up or restore a local workspace

Supply a strong passphrase of at least 12 characters via `OPENGTM_BACKUP_PASSPHRASE` in the CLI environment. Store the passphrase separately. Choose a new file on a filesystem that supports hard links, such as NTFS.

```powershell
opengtm engine stop
opengtm engine backup C:\Backups\workspace.ogtm
opengtm engine start
```

To restore on a new x64 Windows installation, run `opengtm engine restore C:\Backups\workspace.ogtm` **before first starting the local engine**. Restore authenticates the encrypted file and requires an empty destination. Start the engine to inspect the data. Restored jobs stay paused until you stop the engine, run `opengtm engine resume-restored-jobs`, and start it again.

## Build from the checkout

Use the repository's Node and Bun toolchains. The runtime build uses Docker with Linux x64 containers, Compose v2, the repository's initialized Compose environment and internet access for dependencies. Run the standard development setup first. From this directory run:

```sh
cd ../web
bun install --frozen-lockfile
cd ../native
npm ci
npm run build:engine
npm run package:win
```

`npm run build:ui` followed by `npm run dev` launches Electron from source. Remote development only needs the UI. Local engine development also needs the runtime archive. The web build for native clients is written to `apps/native/web`.

For mobile, run `npm run sync:mobile` after changing the web app. Build Android with Android SDK and JDK 21 using `android\gradlew.bat -p android assembleDebug` on Windows. The debug APK is at `android/app/build/outputs/apk/debug/app-debug.apk`. On macOS, open `ios/App/App.xcodeproj` in Xcode, select a simulator or signing team and build the App scheme.

## Verification

- `scripts/smoke-agent-access.cjs` creates a disposable release backend and drives administrator setup, credential creation and revocation through Electron. It requires Docker and the local runtime image.

- `scripts/smoke-desktop.cjs` opens real Electron windows, reaches the setup or login screen on the local and remote backends, and checks isolation with synthetic credentials. Start the local engine and development server first. Set `OPENGTM_DESKTOP_EXE` to test a packaged executable.
- `bun run test:native` in `apps/web` builds the UI as the phone apps ship it and drives it in Chromium at phone width against a stand-in server on another origin: choosing a server, signing in, reopening after the app is killed or the access token has expired, returning to the foreground, signing out and switching server. It also takes the network away: reopening the killed app offline on kept data, returning to the foreground offline, a session that ended or expired meanwhile, and what **Switch server** removes. Set `OPENGTM_NATIVE_E2E_PORT` if another checkout on the machine may be running the suite. Chromium's storage stands in for the Keychain and Keystore. Check those, the status bar and the safe area on a device.
- `scripts/smoke-offline.py` exercises setup, Company reads, MCP revocation, inference, and recovery. Run it **only in a disposable, empty** `opengtm-desktop-runtime:local` container with networking disabled, mounting the script read-only and selecting `/usr/local/bin/python` as the entrypoint.
- The [platform roadmap](../../docs/plans/2026-11-28-desktop-mobile-web-roadmap.md) covers hosted accounts, device pairing, mobile offline editing, updates, and additional desktop operating systems.

On Windows, starting **This computer** with an updated package upgrades compatible local engine components after verifying the bundled archive. Existing workspaces and login sessions stay in the private WSL database. The updater waits for an idle engine and retains the previous executables under `/opt/opengtm-before-*`.
