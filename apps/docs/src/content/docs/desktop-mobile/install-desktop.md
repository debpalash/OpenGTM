---
title: Install the desktop app
description: Download the OpenGTM Desktop preview for Windows, macOS or Linux, verify it, and choose where the backend runs.
sidebar:
  order: 1
---

OpenGTM Desktop is the same workbench as the web app in its own window. On
Windows x64 it can also run the whole backend on your computer. The desktop
builds are previews: read the [support matrices](/desktop-mobile/support/)
before you rely on one.

## Download

Open the [OpenGTM Desktop releases](https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Desktop&expanded=true)
and take the newest one. Each release lists its files, their signing status and
a `SHA256SUMS.txt`.

| Your computer | File to download | Where the backend runs |
| --- | --- | --- |
| Windows x64 | The Windows setup executable | On this computer (needs WSL 2), or on a server |
| Mac with Apple silicon | The macOS arm64 ZIP | On a server |
| Mac with an Intel processor | The macOS x64 ZIP | On a server |
| Linux x64 | The `.deb`, the AppImage or the `.tar.gz` archive | On a server |

There is no build for Windows on Arm or Linux on Arm. The Intel Mac ZIP, the
`.deb` and the AppImage start with release 0.1.22.

Compare the SHA-256 of your download with its line in `SHA256SUMS.txt`:

```powershell
Get-FileHash .\OpenGTM-*-Windows-x64.exe -Algorithm SHA256
```

```bash
shasum -a 256 OpenGTM-*      # macOS
sha256sum OpenGTM-*          # Linux
```

## Windows

Run the setup executable. The preview installer is unsigned, so Windows shows
a warning for an unknown publisher. If you have a workspace URL, choose
**Connect to a server** and sign in. This works without WSL.

### Run locally with WSL 2

1. Check `wsl --status` in PowerShell. If WSL is missing, run `wsl --install`
   in an administrator terminal and restart Windows.
2. Open OpenGTM and choose **This computer**. On first use the app verifies its
   bundled archive and imports a private WSL distribution named
   `OpenGTM-Desktop`. Allow disk space for the installer and the expanded
   distribution.
3. Create your administrator and workspace.

If the import fails, check free disk space and WSL status before choosing
**This computer** again. Keep any existing `OpenGTM-Desktop` distribution.
It holds your local workspace.

The local engine contains the API, worker, scheduler, MCP server,
PostgreSQL 16, Redis, the browser service and a small local model. Closing the
window leaves jobs running. **Workspace → Stop local engine** stops them.
Startup logs are in `%LOCALAPPDATA%\OpenGTM`.

Already running OpenGTM with Docker Compose? You can
[move that installation into Desktop](/desktop-mobile/migrate-from-compose/).

## macOS

Check **Apple menu → About This Mac**. Choose the arm64 ZIP for an Apple
chip or the x64 ZIP for an Intel processor. Extract the ZIP and move
**OpenGTM** to Applications. The preview is ad-hoc signed and has no Apple
notarization, so macOS does not treat it as software from an identified developer.

The Mac build needs a server. Under **Connect to a server**, enter the HTTPS
address of your workspace and choose **Connect**. If you copied a link such
as `https://gtm.example.org/overview`, enter only `https://gtm.example.org`.
Sign in on the next screen. **Install on a server via SSH** is for setting
up a new Linux host.

## Linux

On Debian or Ubuntu, install the `.deb` with `sudo apt install`. Elsewhere, make
the AppImage executable and run it (it needs FUSE 2), or extract the archive and
run `./opengtm-desktop` from the extracted directory, in a graphical session with
GTK 3 installed. The Linux downloads connect to a server. They do not include the
local engine.

## Clean a list without a server

In a source build, choose **Clean CSV** or press **Ctrl+Shift+O** (**⌘⇧O** on Mac).
Drop a CSV or TSV or paste rows with headers. Choose the website column and
save the first row per host or the full report. Matching uses the bundled
Global 100 snapshot. No sign-in, uploads or WSL required.

## Choose a backend

| Choice | What it does |
| --- | --- |
| **This computer** | Windows x64 only. Starts the local engine. The API listens on `127.0.0.1:43123`. |
| **Connect to a server** | Enter the HTTPS origin of an OpenGTM server, for example `https://gtm.example.org`, and sign in with an account on that server. |
| **Install on a server via SSH** | Installs the Compose stack on a Linux host that already runs Docker with Compose v2, then opens it. |

Each window keeps one backend and its own login. **Workspace → New connection
window** opens another. In source builds the title identifies the server.
If reconnecting fails, **Stop reopening on launch** keeps your saved shortcut.

If the server restricts CORS, add `opengtm-app://workspace` to its
comma-separated `CORS_ORIGINS`. The reverse proxy must pass API requests,
events and WebSocket upgrades. See [Quickstart (Docker)](/getting-started/quickstart/#server)
for the server itself.

## Update

From release 0.1.22, the Windows installer and the AppImage offer newer releases
in the Workspace menu. For other downloads, and for releases up to 0.1.20, install
the newer release over the old one.
On Windows, the next start of **This computer** verifies the new package and
upgrades the local engine in place. Your workspace and login sessions stay in
the private database, and the previous engine files are kept under
`/opt/opengtm-before-*` inside the distribution.

## Back up a local workspace

Set a passphrase of at least 12 characters in `OPENGTM_BACKUP_PASSPHRASE`, then
use the CLI that ships in the installation at `resources\engine\opengtm.exe`:

```powershell
opengtm engine stop
opengtm engine backup C:\Backups\workspace.ogtm
opengtm engine start
```

To restore on a new x64 Windows installation, run
`opengtm engine restore C:\Backups\workspace.ogtm` before first starting the
local engine. Restored jobs stay paused until you stop the engine, run
`opengtm engine resume-restored-jobs` and start it again.

The [native app guide](https://github.com/debpalash/OpenGTM/blob/main/apps/native/README.md)
in the repository covers agent access, the Global 100 demo and building from
source.
