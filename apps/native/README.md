# OpenGTM desktop and mobile

The Electron desktop app and Capacitor mobile apps ship the OpenGTM React workbench. Each connection opens one backend. A Windows desktop window can run the bundled backend or connect to a server. Android and iOS use a reachable HTTPS server.

## Downloads

Choose the newest `desktop-v` [desktop preview](https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Desktop&expanded=true) or `mobile-v` [mobile preview](https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Mobile&expanded=true). Each release lists its artifacts, signing status and SHA-256 checksums.

| Client | Install and open |
| --- | --- |
| Windows x64 | Run the setup executable. For a local workspace, enable WSL 2 first. |
| Mac | Extract the `macOS-arm64` ZIP on Apple silicon or the `macOS-x64` ZIP on an Intel Mac and move OpenGTM to Applications. This developer preview is unnotarized. |
| Debian or Ubuntu x64 | Install the `.deb` with `sudo apt install ./OpenGTM-<version>-Linux-amd64.deb`, then open OpenGTM from the application menu. |
| Other Linux x64 | Make the `.AppImage` executable with `chmod +x` and run it. It needs FUSE 2 (`libfuse2`). Or extract the tarball and run `opengtm-desktop` from the extracted directory. |
| Android 7.0+ | Download the APK from the mobile release and open it on your phone to install. Uninstall an earlier preview first because each preview has its own development certificate. |
| iOS Simulator | Extract the ZIP on a Mac, boot an iOS simulator in Xcode, then run `xcrun simctl install booted /path/to/App.app`. For an iPhone, build the App scheme in Xcode using your signing team, or sign the unsigned archive from the mobile release. |

The Intel Mac ZIP, the `.deb`, the AppImage and in-app updates start with desktop release 0.1.22.

macOS, Linux and mobile clients connect to your OpenGTM HTTPS server. Windows also includes the local engine. The Linux downloads listed above do not contain the engine archive. A Linux build that contains it can [run the local engine with Docker or Podman](#run-the-local-engine-on-linux).

The [support matrices](../docs/src/content/docs/desktop-mobile/support.md) ([published copy](https://opengtm.palash.dev/desktop-mobile/support/)) list which devices, offline features, providers and backend versions are tested, and which are not.

## Clean a list offline

In source builds, choose **Clean CSV** from the launcher, Workspace menu or tray. **Ctrl+Shift+O** (**⌘⇧O** on Mac) brings the same tool window forward without changing your active workspace. No server, sign-in or WSL required.

Drop one UTF-8 CSV or TSV, paste spreadsheet rows with headers, or try the sample. Choose the website column. **Save unique** keeps the first row per valid host; **Full report** includes duplicate references and rows to review. Exact Global 100 matches come from the bundled snapshot, not live verification. Files stay on this computer. **Clear** removes the current list from the window.

## Start on Windows

1. Run the Windows x64 installer from the desktop release. The preview installer is unsigned. The **This computer** backend requires WSL 2.
2. Open **OpenGTM → This computer**. On first use the app verifies the bundled archive and imports the private `OpenGTM-Desktop` WSL distribution. Allow space for both the installer and the expanded distribution. The end-user machine needs neither Docker nor a separately installed database, model, or language runtime.
3. Create your administrator and workspace. **This computer** handles first-run authorization inside the local engine. The local API listens on `127.0.0.1:43123`.
4. Use **Workspace → New connection window** to open another server. Each window has its own login session and destination. Closing the UI leaves jobs running. **Workspace → Stop local engine** drains the instance.

Source builds restore the window size and position. Check the title for the current server. If automatic reconnect fails, **Stop reopening on launch** keeps the shortcut and saved session without retrying it next time.

Click the OpenGTM icon in the Windows notification area to bring your workspace forward. In the workspace menu (…), enable **Keep in taskbar tray on close** to hide the final window and reopen it from the icon. Right-click the icon for a new connection window or **Quit**.

The distribution contains the Go API, worker, scheduler, MCP server, PostgreSQL 16, Redis, browser service and llama.cpp with Qwen2.5-0.5B-Instruct. The bundled model supports local inference. Activities that fetch websites, send messages or call external providers still require their respective services and credentials. Workspace data is in `/var/lib/opengtm-desktop` inside the distribution. Startup logs are under `%LOCALAPPDATA%\OpenGTM`.

The Windows build was verified with a fresh install. The published 0.1.20 installation contains Android build output below `resources\app.asar.unpacked\node_modules\@capacitor`. An upgrade moves every old file into a temporary directory, where some of those names exceed the Windows path limit, so the 0.1.20 uninstaller fails with error 2. Installers built before 0.1.22 stop there: `/S` waits on a hidden message box. For those, delete that `@capacitor` directory and run the installer again. The installer built from this source (`build/installer.nsh`) removes the directory itself, and packages no longer include the mobile libraries. The local engine and its data are not involved.

## Run the local engine on Linux

A Linux x64 or arm64 desktop build that contains the engine archive offers **This computer**. It runs the same archive the Windows app imports into WSL, as a container. macOS does not offer **This computer** yet.

1. Install [Docker Engine](https://docs.docker.com/engine/install/) or [Podman](https://podman.io/docs/installation) and confirm that `docker version` or `podman info` succeeds for your account without `sudo`. Docker is used when both answer. Connecting to a server needs neither.
2. Build the archive on the same CPU architecture with `npm run build:engine`, then start the desktop with `npm run build:ui` and `npm run dev`. `electron-builder --linux` copies the archive from `engine/dist` into the package when it is present.
3. Choose **This computer**. On first use the app verifies the archive, imports it as the image `opengtm-desktop-runtime` and starts the container `opengtm-desktop-engine`. Allow about 2.3 GB for the image in addition to the 1.15 GB archive. Without a working container runtime the connection picker says what to install or start.
4. Create your administrator and workspace. The API is published on `127.0.0.1:43123` only. PostgreSQL, Redis, the browser service and the model listen inside the container.

Closing the window leaves the engine running. **Workspace → Stop local engine** drains it, and it stays stopped until you choose **This computer** again, including after a restart of the computer. Workspace data is in the volume `opengtm-desktop-data`, mounted at `/var/lib/opengtm-desktop`. Removing the container keeps the workspace. Removing the volume deletes it.

`docker logs opengtm-desktop-engine` shows engine output, and each service writes a log in the volume. A failed start appends the container log to `engine-startup.log` in the `OpenGTM` directory under the desktop configuration directory, normally `~/.config/OpenGTM/OpenGTM`.

Starting **This computer** with a newer archive imports it, waits for an idle engine, and replaces the container while keeping the volume. The previous image stays on disk. An older archive is refused once a newer one has run.

From the checkout, `node apps/native/cli.mjs engine start|status|stop` controls the same engine without a window, `engine backup` and `engine restore` work as [described below](#back-up-or-restore-a-local-workspace), and `--profile local` reaches its MCP server.

The browser service runs Chromium with its sandbox, using the browser service's seccomp profile. On Ubuntu 23.10 and later, AppArmor blocks the user namespaces the sandbox needs until you run `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`. The engine starts either way, and Chromium then fails to launch for activities that render pages.

## Updates

OpenGTM asks GitHub for the newest desktop release a few seconds after it opens and tells you once when there is one. **Workspace → Check for updates…** checks at any time. Clear **Check for updates on launch** in the same menu to stop the automatic check. The check requests the public release list from `api.github.com` and sends no account or workspace data.

| Installation | What an update does |
| --- | --- |
| Windows installer | **Download update** fetches the new installer in the background. **Restart and install** then closes the windows, runs the installer and reopens OpenGTM. |
| Linux AppImage | **Download update** fetches the new AppImage. **Restart and install** replaces the AppImage file and reopens it, so the file must be in a folder you can write to. |
| Mac, `.deb` and tarball | **Open download page** opens the release. Install the new download in place of the current one. |

Nothing is downloaded or installed until you choose it, and choosing **Later** keeps the offer in the Workspace menu. Jobs in the local Windows engine keep running while the app restarts. The download is compared with the SHA-512 digest published in the release before it can be installed. The preview installers are unsigned, so this check detects a corrupted or mismatched download and relies on the GitHub release for authenticity. A release published without update metadata is offered as a link on every platform.

## Quick chat

While signed in, open the chat bubble to ask a question from the current page. In a company record, **Ask Assistant** prepares first-call questions using saved company facts, with public sources and research dates when available. Edit the prompt and choose **Send** when ready. Select the company name to reopen its record, press **Escape** to minimize chat, or choose **Open full assistant** to continue in the same conversation.

On desktop, choose **Quick chat** from the Workspace menu or the tray. Enable **Global quick chat shortcut** in the Workspace menu to summon it from another app with **Ctrl+Shift+Space** (**⌘⇧Space** on macOS). In the browser, the same shortcut works while OpenGTM has focus.

<p align="center">
  <img src="../../docs/assets/opengtm-desktop-quick-chat.png" alt="Quick chat panel over the Companies table in the desktop window, linked to the Amazon record and holding the first-call questions prompt that Ask Assistant prepared, not yet sent" width="820" />
</p>
<p align="center"><em>Quick chat in the desktop window after <strong>Ask Assistant</strong> on a demo company. Source build from main.</em></p>

## Connect a desktop or phone

Enter the origin of the server, for example `https://gtm.example.org`, then sign in with an account on that server. Browser-based self-hosting instructions are in the [repository guide](../../README.md#self-host-with-docker). If the backend restricts CORS, include the origins you support in its comma-separated `CORS_ORIGINS`, alongside the website origin. Desktop uses `opengtm-app://workspace`, Android uses `https://localhost`, and iOS uses `capacitor://localhost`. The reverse proxy must pass API requests, events and WebSocket upgrades.

<p align="center">
  <img src="../../docs/assets/opengtm-desktop-connect.png" alt="Desktop connection picker titled Open a workspace, with This computer, Install on a server via SSH, and a Connect to a server field holding an example HTTPS address" width="820" />
</p>
<p align="center"><em>Desktop connection picker on Windows. The address is an example.</em></p>

<p align="center">
  <img src="../../docs/assets/opengtm-mobile-connect.png" alt="Connection picker at phone width with a Connect to a server field holding an example HTTPS address" width="160" />
  <img src="../../docs/assets/opengtm-mobile-sign-in.png" alt="Sign-in form at phone width, naming the connected server above the username and password fields, with a Switch server button" width="160" />
  <img src="../../docs/assets/opengtm-mobile-companies.png" alt="Companies list at phone width with search, column and sort controls above company marks, names and domains" width="160" />
  <img src="../../docs/assets/opengtm-mobile-company.png" alt="Amazon company record at phone width with Ask Assistant, Find contacts, Draft outreach and collapsed sections for relationships, website details, domain registration and the outreach brief" width="160" />
  <img src="../../docs/assets/opengtm-mobile-outreach.png" alt="Draft outreach at phone width: an initial email for Amazon with its subject and body prefilled from the saved company brief" width="160" />
</p>
<p align="center"><em>The mobile app's web UI in Chromium at a 390×844 phone viewport, connected to a local test server over loopback. These are not captures of a physical device.</em></p>

The phone must be able to reach the server by its HTTPS hostname. Loopback on a phone refers to the phone itself. To offer a hosted account entry, set `VITE_OPENGTM_CLOUD_URL` to your deployed OpenGTM HTTPS origin **when building the UI**. The service operator supplies the deployment, domain and accounts.

The phone app reopens the server you last connected to and keeps you signed in after the app is closed or the phone has been asleep. Your session is kept in the iOS Keychain or in Android Keystore-encrypted storage, one entry per server, and is never synced to another device. It lasts as long as you open the app within the server's refresh-token lifetime (`REFRESH_TOKEN_EXPIRE_MINUTES`, 14 days by default). When you return to the app it renews the session, reconnects live updates and reloads the page you were on.

**Sign out** ends the session on the server, removes it from the device and stays on the same server. **Switch server** also forgets the server, so reconnecting to it asks for your password again. iOS keeps Keychain items when an app is deleted. Sign out before removing the app from a device you share.

**Settings → Devices** lists the browsers, desktop windows and phones signed in to your account on that server, with when each was last active. **Sign out** on another device's row revokes it: that device returns to the sign-in page the next time it contacts the server, or when it next wakes, and removes its stored session. Use it for a phone you no longer have. This needs a server at schema 8 or later; on an older server the tab reports that the list is unavailable. Operators: see the [device sessions runbook](../../docs/go-port/runbooks/device-sessions.md).

## Pair a phone with a computer

A signed-in desktop window or browser can sign your phone in, so you do not type your password on it. The computer must be connected to an HTTPS address the phone can reach. The Windows local engine (**This computer**) cannot be paired.

1. On the computer, open **Settings → Devices** and choose **Pair a phone**.
2. Scan the QR code with the phone's camera app and open it in OpenGTM. Check the server address on the phone and choose **Pair this phone**. If your camera app does not offer to open OpenGTM, open the app, choose **Pair with a computer** on the connection or sign-in screen, and type the server address and the code.
3. Compare the six-digit number on the two screens and choose **Approve** on the computer.

The phone opens the server, signed in with a session of its own that you can revoke under **Settings → Devices**. The code works once and expires after five minutes. A pairing link can come from anyone, so continue only when your own computer is showing that code. The app has no scanner of its own and asks for no camera permission. Pairing needs a server at v4.0.0 (schema 10) or later. Operators: see the [device pairing runbook](../../docs/go-port/runbooks/device-pairing.md).

## Lose the connection in development builds

When the server cannot be reached, a line under the toolbar says so and shows when the data on screen was last refreshed. The open workspace keeps showing what it had loaded. Desktop and mobile also keep the last-loaded companies, people, outreach sequences and runs on the device for the signed-in account and workspace: at most about 4 MB per workspace, for three workspaces and seven days. Signing out removes them.

In a draft sequence, **Edit draft** stores your unsaved edits on the device as you type, in the browser as well. They are still there after a reload or after the app is closed. **Save changes** needs a connection. It first confirms your account and the draft's latest version. If a teammate changed the draft meanwhile, both versions are shown and you choose **Save my draft**, **Use workspace version** or **Copy my text**. Activating, sending and enrolling stay unavailable until you are back online. Signing out asks before removing unsaved drafts.

Opening the phone app with no connection reopens the server and workspace you last used from the data kept on the device, under the same line. When the server answers again, the app confirms your session before anything is saved. If the session was ended meanwhile, you return to sign-in and the kept data is removed. Without a connection, kept data is shown for at most seven days after it was last loaded and never past the end of your session. On a phone, **Switch server** removes the kept data as **Sign out** does and asks first if there are unsaved drafts.

## Open the phone app from a link

A link opens the phone app at a screen of a particular server. It names the server and the screen and nothing else.

```text
opengtm://open?server=https%3A%2F%2Fgtm.example.org&path=%2Fagents%2F42
opengtm://open?server=https%3A%2F%2Fgtm.example.org&path=%2Foutreach%3Fdraft%3D<draft id>&workspace=<workspace id>
```

`server` is the server's origin and `path` is one of the screens below, both URL-encoded. `workspace` is optional. The `opengtm://` form works with every build of the app and needs nothing from the server.

| Screen | `path` |
| --- | --- |
| Overview | `/overview` |
| Agents, or one run | `/agents`, `/agents/<job id>` |
| Outreach, or one draft | `/outreach`, `/outreach?draft=<draft id>` |
| A workbook | `/workbooks/<workbook id>` |
| Signals, notifications | `/signals`, `/notifications` |

Any other path opens the server's overview, and any other query parameter is dropped. An `open` link only shows a screen. It cannot send, enroll or delete, and it carries no sign-in.

- A link for the server the app is connected to opens the screen. If you are signed out, you sign in first and then arrive at the screen.
- A link for any other server shows the server's full address and asks before connecting. This applies to servers the phone has used before as well. Nothing is sent to that server until you agree. Your session on the current server stays on the phone.
- This works when the link starts the app and when the app is already running.

Any Android app can register the `opengtm://` scheme, so another app could be offered the same link. An `open` link contains nothing secret. A pairing link carries a one-time code, which is useless without your approval on the computer.

### Ordinary https links

The app can also open `https://` links, called universal links on iOS and app links on Android. The phone only hands an `https://` link to an app whose build lists that host, and only when the host confirms the app in a file under `/.well-known/`. The host list is compiled into the app. A published OpenGTM app therefore opens `https://` links only for the hosts its publisher built in, and cannot be pointed at a self-hosted domain afterwards. The published preview builds list no host.

To use `https://` links for your own server, build the app yourself:

1. **Android.** Build with your host, for example `android\gradlew.bat -p android assembleRelease -PopengtmAppLinkHosts=gtm.example.org`, and sign the APK with your key. Several hosts are separated by commas. On the server set `APP_LINKS_ANDROID_SHA256_FINGERPRINTS` to the SHA-256 fingerprint of that signing certificate (`keytool -list -v -keystore <keystore>`), and `APP_LINKS_ANDROID_PACKAGE` if you changed the application id.
2. **iOS.** In Xcode, give the app your own bundle identifier and team, then add the **Associated Domains** capability with `applinks:gtm.example.org`. This needs a paid Apple Developer team. On the server set `APP_LINKS_IOS_APP_IDS` to `<Team ID>.<bundle identifier>`.
3. **Server.** With those variables set, the API serves `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`. Your reverse proxy must pass both paths to the API on the same host the links use, over HTTPS with a valid certificate and without redirects.

A page of the server, such as `https://gtm.example.org/agents/42`, then opens the app at that screen, with the same rules as above. The build registers only the screens in the table.

A publisher who wants one app to serve many self-hosted servers can compile in a single link host of their own. A link `https://<link host>/open?server=<origin>&path=<screen>` on a compiled-in host is treated exactly like the `opengtm://` form. That host must serve the two `/.well-known/` files and a page for people who do not have the app. No such host exists for the preview builds.

The QR code shown for [pairing](#pair-a-phone-with-a-computer) is the one other `opengtm://` link, `opengtm://pair?server=<origin>&code=<code>`. It shows the server's address and the code, and sends nothing until you confirm. `https://` links cannot start pairing.

The desktop app does not register `opengtm://`.

## Phone notifications

The phone can be notified when a run finishes or fails and when an outreach draft is waiting for review. Notifications are off until you turn them on in **Settings → Notifications**, which is the first time the phone asks for permission. The tab appears only when both the server and the app build can deliver them.

- You choose which of the three events notify you. They are sent for the workspace you have open. Runs have no owner, so every member who opted in is told about a workspace's runs.
- A notification says only that a run finished, a run failed or a draft is waiting. **Show details in notifications** adds the name of the run or the contact, which can then be read on the lock screen.
- Tapping a notification opens the run or the draft through the same checks as a link.
- Signing out, switching server or turning the setting off removes the phone from the server and discards its device token. Signing in again on the same phone resumes without a new prompt.

Delivery is best effort. A notification the provider does not accept is dropped. It is not retried.

Push credentials belong to one app identity. Google delivers only to the Firebase project in the app's `google-services.json`, and Apple only for the bundle identifier and team that signed the app. A server can therefore notify only an app built for its own credentials. The preview builds have no Firebase project and no push entitlement, so they never offer the setting. To use notifications, build the app and configure the server together:

1. **Android app.** Create a Firebase project, add an Android app with the application id, and put its `google-services.json` in `android/app/` before building. A build without that file reports that it cannot receive notifications and never contacts Firebase.
2. **iOS app.** With your own bundle identifier and a paid Apple Developer team, add the **Push Notifications** capability in Xcode. Create an APNs authentication key (`.p8`) in the Apple developer account.
3. **Server.** Give the API and the worker the same variables, described in the [configuration guide](../docs/src/content/docs/self-hosting/configuration.md): `PUSH_FCM_CREDENTIALS_FILE` (a Firebase service-account JSON) for Android, and `PUSH_APNS_KEY_FILE`, `PUSH_APNS_KEY_ID`, `PUSH_APNS_TEAM_ID` and `PUSH_APNS_TOPIC` (the bundle identifier) for iOS. Set `PUSH_APNS_SANDBOX=true` for apps run from Xcode. With none of them set the feature is off and the app shows nothing.

The server calls `fcm.googleapis.com` and `api.push.apple.com` directly. It sends the device token, the generic or detailed text, and the screen to open.

## Install a Linux server from desktop

1. Choose **Workspace → New connection window → Install on a server via SSH**. Enter the SSH host, port, username and the workspace HTTPS URL. Choose a password or select a private key file. Encrypted private keys accept a passphrase.
2. The server needs Bash, Git, curl, standard Linux utilities, a running Docker daemon with Compose v2, and internet access to build dependencies. The SSH account needs Docker access. For **Set up with Caddy**, point the domain at this server and allow inbound TCP ports 80 and 443. For **Use my reverse proxy**, route the workspace origin to `127.0.0.1:3000`.
3. Compare the SSH fingerprint with your provider’s console and approve the installation. The desktop saves the approved host fingerprint. SSH credentials are used in memory. The desktop transfers the bundled backend sources, generates the server configuration, starts Compose and checks the backend.
4. Open **First admin setup token** if shown, then **Open workspace** to set up your account. The same HTTPS URL works in the browser and mobile clients.

The files live under `~/opengtm-desktop-server/app` and Docker uses the project name `opengtm_ssh`. Rerun the same installer and settings to retry an interrupted installation. Run `docker compose ps` in that directory to inspect it. Installer output is in `~/opengtm-desktop-server/install.log`. For a missing first-run token, check `docker compose logs api-go` on the server. A different package or origin requires a separately planned upgrade. For development, run `npm run build:server` before exercising desktop SSH installs.

## Try the Global 100 demo

On **Overview**, select **Install Global 100 demo**. Open **Global 100 account research** for the ranked list, or **Records → Companies** for the company websites. The snapshot uses the first 100 companies in the [2026 Fortune Global 500 by revenue](https://fortune.com/ranking/global500/2026/). Each record includes a link to its source profile. **Remove demo workspace** on its Overview deletes the workspace and its edits. Reinstalling creates a fresh copy.

Choose **Update demo profiles** to fill missing research in an existing demo. In **Companies**, open Amazon, Walmart, Apple, Alphabet or Microsoft for a sourced brief. **Find contacts** opens role discovery. **Draft outreach** on the company overview opens an editable opt-in sequence and also works for companies without a brief. Saving creates a draft with zero recipients. Company marks are bundled for offline use. **Website details** shows the latest readable page. **Domain registration and DNS** shows observed nameservers and dated registry information where available.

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

## Move a Compose installation into Desktop

`opengtm engine import-server` builds a local workspace from the `pg_dump -Fc` backup of a Docker Compose deployment and that server's `.env` file. Run it on x64 Windows while the local engine is stopped and holds no workspace.

```powershell
opengtm engine import-server C:\Migration\opengtm-server.dump C:\Migration\server.env
opengtm engine start
```

The import restores the archive into a new private database and refuses a schema newer than this engine supports. An older schema is upgraded. The engine keeps the server's `SECRET_KEY`, and `SECRETS_MASTER_KEY` when set, so saved provider keys and workspace secrets stay readable. Every other engine credential is new. The command prints the restored row count of every table for comparison with the server. Imported jobs stay paused like restored ones until you stop the engine, run `opengtm engine resume-restored-jobs`, and start it again. Settings that exist only in the server's `.env` are not imported. A server using `SECRETS_PROVIDER=vault_transit` or the Python v3.0.0 schema is refused.

The [migration page](../docs/src/content/docs/desktop-mobile/migrate-from-compose.md) has the server-side backup commands and the validation steps.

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

On Linux, `npx electron-builder --linux --x64 --publish never` writes the AppImage, `.deb`, tarball and `latest-linux.yml` to `release/` after `npm run build:ui` and `npm run build:server`. On a Mac, `--mac --arm64 --x64` writes one ZIP for each architecture.

Release artifacts come from the [Native app previews workflow](../../.github/workflows/native-builds.yml). A push to a `release/native-*` branch or a manual run builds every platform and rehearses the release checks without creating a release. Pushing `desktop-v<version>` or `mobile-v<version>` also stages a draft pre-release with its checksums, using the notes in [`release-notes`](release-notes). A maintainer reviews and publishes the draft.

### Publish a desktop release

In-app updates read the release tagged `desktop-v<version>`, where the version is three plain numbers such as `desktop-v0.1.22`. Draft releases and other tags are ignored, so installed apps see a release only after the maintainer publishes the draft. Pre-releases are offered. The workflow attaches these files under the names the build gives them, with `SHA256SUMS.txt`:

| Platform | Files |
| --- | --- |
| Windows | `OpenGTM-<version>-Windows-x64.exe`, `latest.yml` and `OpenGTM-<version>-Windows-x64.exe.blockmap` |
| Linux | `OpenGTM-<version>-Linux-x86_64.AppImage`, `latest-linux.yml`, `OpenGTM-<version>-Linux-amd64.deb` and `OpenGTM-<version>-Linux-x64.tar.gz` |
| Mac | `OpenGTM-<version>-macOS-arm64.zip` and `OpenGTM-<version>-macOS-x64.zip` |

`latest.yml` and `latest-linux.yml` turn on download and install for that platform. The block map lets later updates download only the changed parts of the installer. Mac releases need no metadata file while Mac builds link to the release.

Each metadata file names one installer with its size and SHA-512 digest, and the updater refuses a download that differs. `scripts/check-update-metadata.mjs` compares every `latest*.yml` with the files beside it in the packaging jobs and again over the gathered release files, so a file renamed or rebuilt after packaging fails the run. Replace release assets only by running the workflow again for the tag. Releases up to 0.1.20 have no updater, so those installations are replaced by hand; installations of 0.1.22 and later are offered each new release.

For mobile, run `npm run sync:mobile` after changing the web app. Build Android with Android SDK and JDK 21 using `android\gradlew.bat -p android assembleDebug` on Windows. The debug APK is at `android/app/build/outputs/apk/debug/app-debug.apk`. On macOS, open `ios/App/App.xcodeproj` in Xcode, select a simulator or signing team and build the App scheme.

## Verification

- `scripts/smoke-agent-access.cjs` creates a disposable release backend and drives administrator setup, credential creation and revocation through Electron. It requires Docker and the local runtime image.

- `scripts/test-local-engine.mjs` checks backend selection, prerequisite messages and the container lifecycle against a simulated runtime. Run it with `node --test`.
- `scripts/smoke-local-engine.mjs` drives a disposable engine through Docker or Podman: import, first start, setup, MCP, stop, restart, encrypted backup, restore onto empty storage and a package update. It uses its own container, volume, image and port `43923`, removes them afterwards and prints its measurements. `scripts/smoke-local-engine-ui.cjs` chooses **This computer** in the Linux desktop window with and without a container runtime. The [Linux engine workflow](../../.github/workflows/native-local-engine.yml) builds the archive for x64 and arm64 and runs all three.
- `scripts/smoke-local-engine-wsl.mjs` drives the same lifecycle through the Windows backend with a real WSL 2, in its own `OpenGTM-Smoke-*` distribution that it unregisters afterwards. The engine workflow runs it on a Windows runner. WSL 2 distributions share one network namespace, so on a computer with a running engine set `OPENGTM_SMOKE_PRIVATE_NETWORK=1` to keep the disposable engine's ports to itself.
- `scripts/smoke-desktop.cjs` opens real Electron windows, reaches the setup or login screen on the local and remote backends, and checks isolation with synthetic credentials. Start the local engine and development server first. Set `OPENGTM_DESKTOP_EXE` to test a packaged executable.
- The [Windows clean install workflow](../../.github/workflows/windows-clean-install.yml) installs a CI-built installer on a new GitHub-hosted Windows machine with WSL 2. `scripts/smoke-clean-install.cjs` drives the installed app through **This computer** and a server opened by address: first administrator, CSV import and export, restart, encrypted backup and restore, and an in-place upgrade from the previous release. It runs after every installer build. Run it only on a disposable machine.
- `node --test scripts/test-server-import.mjs` checks how the server import reads the env file and hands the keys and archive to the engine.
- `../../scripts/release/rehearse-compose-to-desktop.sh` imports the backup of a seeded Compose stack into the local runtime image and checks row counts, paused jobs, sign-in and a saved provider key. It requires Docker, Node and the local runtime image.
- `bun run test:native` in `apps/web` builds the UI as the phone apps ship it and drives it in Chromium at phone width against a stand-in server on another origin: choosing a server, signing in, reopening after the app is killed or the access token has expired, returning to the foreground, signing out, switching server, listing and revoking devices, and being revoked from another device while in use, asleep or closed. It also takes the network away: reopening the killed app offline on kept data, returning to the foreground offline, a session that ended or expired meanwhile, and what **Switch server** removes. Set `OPENGTM_NATIVE_E2E_PORT` if another checkout on the machine may be running the suite. It also pairs the phone with a stand-in computer and with the **Pair a phone** panel in a second browser (`e2e/native/pairing.spec.ts`): typed codes and pairing links, confirmation before anything is sent, approval, denial and expiry, and revoking or signing out the paired phone. It cannot show a camera app reading the QR code or handing the link to the app. Chromium's storage stands in for the Keychain and Keystore. Check those, the status bar and the safe area on a device.
- The same command runs `e2e/native/mobile-links.spec.ts`, which stands in for the native shell: it delivers the launch URL, `appUrlOpen`, the permission answer, a device token and a tapped notification through the bridge Capacitor's plugins call on Android. It covers link routing when the app is started by a link and when it is running, signed in and signed out, the prompt for another server, the allow-list, and the notification opt-in, registration and sign-out. It cannot show the operating system routing a link or a notification arriving.
- `bun e2e/native/android-links.smoke.ts --apk ../native/android/app/build/outputs/apk/debug/app-debug.apk` in `apps/web` checks links on an Android emulator or phone attached over adb. It opens `opengtm://` links, a pairing link among them, with `am start`, drives the app's webview over its debugging socket, and uses the device's real Keystore. Add `--app-link-host <host>` for an APK built with `-PopengtmAppLinkHosts`. It clears the app's data on that device. Notification delivery needs a Firebase project or an APNs key and a physical iPhone, and has no automated check.
- `node --test scripts/test-updates.mjs` covers version comparison, release tag filtering, the per-platform choice between installing and linking, and the consent steps of the updater.
- `node --test scripts/test-update-metadata.mjs` covers the release metadata check, including a renamed installer, a rebuilt one and a missing metadata file.
- `scripts/check-linux-packages.sh` runs in the Linux packaging job. It installs the `.deb`, validates the desktop entry and icon of both packages, compares the AppImage with `latest-linux.yml` and starts the installed app.
- `scripts/smoke-offline.py` exercises setup, Company reads, MCP revocation, inference, and recovery. Run it **only in a disposable, empty** `opengtm-desktop-runtime:local` container with networking disabled, mounting the script read-only and selecting `/usr/local/bin/python` as the entrypoint.
- The [platform roadmap](../../docs/plans/2026-11-28-desktop-mobile-web-roadmap.md) covers hosted accounts, mobile offline editing, updates, and additional desktop operating systems.

On Windows, starting **This computer** with an updated package upgrades compatible local engine components after verifying the bundled archive. Existing workspaces and login sessions stay in the private WSL database. The updater waits for an idle engine and retains the previous executables under `/opt/opengtm-before-*`.
