OpenGTM Desktop 0.1.23 is a preview for Windows x64, Apple silicon and Intel Macs, and Linux x64.

[Read the shared OpenGTM 4.1.0 changelog](https://github.com/debpalash/OpenGTM/blob/desktop-v0.1.23/CHANGELOG.md#410---2026-12-12) for all server, desktop and mobile changes.

Upgrade remote servers to 4.1.0 first. Windows includes local engine 0.1.7. Back up your local workspace before upgrading and allow running jobs to finish.

## Install

- **Windows** — run the unsigned installer. Choose **This computer** for the bundled WSL 2 backend, or connect to an HTTPS server. The installer includes the local model, database, worker and MCP service.
- **macOS** — extract the `macOS-arm64` ZIP on Apple silicon or the `macOS-x64` ZIP on an Intel Mac and move OpenGTM to Applications. This preview is ad-hoc signed and has no Apple notarization.
- **Linux** — on Debian or Ubuntu, install the `.deb` with `sudo apt install ./OpenGTM-0.1.23-Linux-amd64.deb`. Elsewhere, make the `.AppImage` executable with `chmod +x` and run it, which needs FUSE 2 (`libfuse2`), or extract the `.tar.gz` and run `./opengtm-desktop` from the extracted directory in a graphical Linux session with GTK 3 installed. The Linux packages are unsigned.
- **Updates** — the Windows installer and the AppImage offer later releases from the Workspace menu and check each download against the SHA-512 digest in `latest.yml` or `latest-linux.yml`. The other downloads link to the release page. The installers are unsigned, so the digest detects a damaged or mismatched download and does not prove who built it.
- **All desktops** — connect to your existing backend or install it on a Linux host over SSH. macOS and Linux use a remote backend.

Compare your download against the attached SHA256SUMS.txt. See the [native guide](https://github.com/debpalash/OpenGTM/blob/desktop-v0.1.23/apps/native/README.md) for prerequisites, backups and agent access.
