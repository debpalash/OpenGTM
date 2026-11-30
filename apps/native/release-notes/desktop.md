OpenGTM desktop 0.1.21 is a preview for Windows x64, Apple silicon Macs and Linux x64. Every artifact was built by the repository's Native app previews workflow.

## What's new

- **Quick chat** — open the workspace assistant from the chat bubble, the Workspace menu or the tray. Enable **Global quick chat shortcut** to summon it from another app with **Ctrl+Shift+Space** (**⌘⇧Space** on macOS).
- **Grounded company research** — **Ask Assistant** on a company record prepares first-call questions from the saved company facts, with public sources and research dates when available. On Windows it also works offline with the bundled model.
- **Editable outreach drafts** — **Draft outreach** on the company overview opens an editable opt-in sequence, including for companies without a brief. Saving creates a draft with zero recipients, and a draft changed elsewhere reports the conflict.
- The local engine components in the Windows installer are version 0.1.6. An existing **This computer** workspace is upgraded in place when the engine is idle.

## Install

- **Windows** — run the unsigned installer. Choose **This computer** for the bundled WSL 2 backend, or connect to an HTTPS server. The installer includes the local model, database, worker and MCP service.
- **macOS** — extract the ZIP and move OpenGTM to Applications. This preview is ad-hoc signed and has no Apple notarization.
- **Linux** — extract the archive and run `./opengtm-desktop` from the extracted directory in a graphical Linux session with GTK 3 installed.
- **All desktops** — connect to your existing backend or install it on a Linux host over SSH. macOS and Linux use a remote backend.

Compare your download against the attached SHA256SUMS.txt. See the [native guide](https://github.com/debpalash/OpenGTM/blob/desktop-v0.1.21/apps/native/README.md) for prerequisites, backups and agent access.
