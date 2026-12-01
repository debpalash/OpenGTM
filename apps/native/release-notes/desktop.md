OpenGTM desktop 0.1.22 is a preview for Windows x64, Apple silicon and Intel Macs and Linux x64. Every artifact was built by the repository's Native app previews workflow.

## What's new since 0.1.20

- **Upgrades from 0.1.20 complete** — the Windows installer removes the files that stopped the old uninstaller.
- **Updates and more downloads** — in-app updates for the Windows installer and the AppImage, an Intel Mac ZIP, a `.deb` and an AppImage.
- **Quick chat** — open the workspace assistant from the chat bubble, the Workspace menu or the tray. Enable **Global quick chat shortcut** to summon it from another app with **Ctrl+Shift+Space** (**⌘⇧Space** on macOS).
- **Grounded company research** — **Ask Assistant** on a company record prepares first-call questions from the saved company facts, with public sources and research dates when available. On Windows it also works offline with the bundled model.
- **Editable outreach drafts** — **Draft outreach** on the company overview opens an editable opt-in sequence. Saving creates a draft with zero recipients, and a draft changed elsewhere reports the conflict.
- **Devices and phone pairing** — **Settings → Devices** lists and revokes signed-in devices and pairs a phone with a one-time code. Needs a v4.0.0 server that the phone reaches over HTTPS.
- **Local engine** — components version 0.1.6; an existing **This computer** workspace is upgraded in place when the engine is idle. Stopping the engine now ends every service process, so browser features work after a restart.

## Install

- **Windows** — run the unsigned installer. Choose **This computer** for the bundled WSL 2 backend, or connect to an HTTPS server. The installer includes the local model, database, worker and MCP service.
- **macOS** — extract the `macOS-arm64` ZIP on Apple silicon or the `macOS-x64` ZIP on an Intel Mac and move OpenGTM to Applications. This preview is ad-hoc signed and has no Apple notarization.
- **Linux** — on Debian or Ubuntu, install the `.deb` with `sudo apt install ./OpenGTM-0.1.22-Linux-amd64.deb`. Elsewhere, make the `.AppImage` executable with `chmod +x` and run it, which needs FUSE 2 (`libfuse2`), or extract the `.tar.gz` and run `./opengtm-desktop` from the extracted directory in a graphical Linux session with GTK 3 installed. The Linux packages are unsigned.
- **Updates** — the Windows installer and the AppImage offer later releases from the Workspace menu and check each download against the SHA-512 digest in `latest.yml` or `latest-linux.yml`. The other downloads link to the release page. The installers are unsigned, so the digest detects a damaged or mismatched download and does not prove who built it.
- **All desktops** — connect to your existing backend or install it on a Linux host over SSH. macOS and Linux use a remote backend.

Compare your download against the attached SHA256SUMS.txt. See the [native guide](https://github.com/debpalash/OpenGTM/blob/desktop-v0.1.22/apps/native/README.md) for prerequisites, backups and agent access.
