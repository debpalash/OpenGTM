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

Any other path opens the server's overview, and any other query parameter is dropped. A link only shows a screen. It cannot send, enroll or delete, and it carries no sign-in.

- A link for the server the app is connected to opens the screen. If you are signed out, you sign in first and then arrive at the screen.
- A link for any other server shows the server's full address and asks before connecting. This applies to servers the phone has used before as well. Nothing is sent to that server until you agree. Your session on the current server stays on the phone.
- This works when the link starts the app and when the app is already running.

Any Android app can register the `opengtm://` scheme, so another app could be offered the same link. The link contains nothing secret.

### Ordinary https links

The app can also open `https://` links, called universal links on iOS and app links on Android. The phone only hands an `https://` link to an app whose build lists that host, and only when the host confirms the app in a file under `/.well-known/`. The host list is compiled into the app. A published OpenGTM app therefore opens `https://` links only for the hosts its publisher built in, and cannot be pointed at a self-hosted domain afterwards. The published preview builds list no host.

To use `https://` links for your own server, build the app yourself:

1. **Android.** Build with your host, for example `android\gradlew.bat -p android assembleRelease -PopengtmAppLinkHosts=gtm.example.org`, and sign the APK with your key. Several hosts are separated by commas. On the server set `APP_LINKS_ANDROID_SHA256_FINGERPRINTS` to the SHA-256 fingerprint of that signing certificate (`keytool -list -v -keystore <keystore>`), and `APP_LINKS_ANDROID_PACKAGE` if you changed the application id.
2. **iOS.** In Xcode, give the app your own bundle identifier and team, then add the **Associated Domains** capability with `applinks:gtm.example.org`. This needs a paid Apple Developer team. On the server set `APP_LINKS_IOS_APP_IDS` to `<Team ID>.<bundle identifier>`.
3. **Server.** With those variables set, the API serves `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`. Your reverse proxy must pass both paths to the API on the same host the links use, over HTTPS with a valid certificate and without redirects.

A page of the server, such as `https://gtm.example.org/agents/42`, then opens the app at that screen, with the same rules as above. The build registers only the screens in the table.

A publisher who wants one app to serve many self-hosted servers can compile in a single link host of their own. A link `https://<link host>/open?server=<origin>&path=<screen>` on a compiled-in host is treated exactly like the `opengtm://` form. That host must serve the two `/.well-known/` files and a page for people who do not have the app. No such host exists for the preview builds.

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
- `bun run test:native` in `apps/web` builds the UI as the phone apps ship it and drives it in Chromium at phone width against a stand-in server on another origin: choosing a server, signing in, reopening after the app is killed or the access token has expired, returning to the foreground, signing out and switching server. Chromium's storage stands in for the Keychain and Keystore. Check those, the status bar and the safe area on a device.
- The same command runs `e2e/native/mobile-links.spec.ts`, which stands in for the native shell: it delivers the launch URL, `appUrlOpen`, the permission answer, a device token and a tapped notification through the bridge Capacitor's plugins call on Android. It covers link routing when the app is started by a link and when it is running, signed in and signed out, the prompt for another server, the allow-list, and the notification opt-in, registration and sign-out. It cannot show the operating system routing a link or a notification arriving.
- `bun e2e/native/android-links.smoke.ts --apk ../native/android/app/build/outputs/apk/debug/app-debug.apk` in `apps/web` checks links on an Android emulator or phone attached over adb. It opens `opengtm://` links with `am start`, drives the app's webview over its debugging socket, and uses the device's real Keystore. Add `--app-link-host <host>` for an APK built with `-PopengtmAppLinkHosts`. It clears the app's data on that device. Notification delivery needs a Firebase project or an APNs key and a physical iPhone, and has no automated check.
- `scripts/smoke-offline.py` exercises setup, Company reads, MCP revocation, inference, and recovery. Run it **only in a disposable, empty** `opengtm-desktop-runtime:local` container with networking disabled, mounting the script read-only and selecting `/usr/local/bin/python` as the entrypoint.
- The [platform roadmap](../../docs/plans/2026-11-28-desktop-mobile-web-roadmap.md) covers hosted accounts, device pairing, mobile offline editing, updates, and additional desktop operating systems.

On Windows, starting **This computer** with an updated package upgrades compatible local engine components after verifying the bundled archive. Existing workspaces and login sessions stay in the private WSL database. The updater waits for an idle engine and retains the previous executables under `/opt/opengtm-before-*`.
