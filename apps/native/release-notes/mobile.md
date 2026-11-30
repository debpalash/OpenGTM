OpenGTM Mobile 0.1.21 connects to an OpenGTM workspace over HTTPS. Every artifact was built by the repository's Native app previews workflow.

## What's new

- **Quick chat** — open the chat bubble to ask the workspace assistant a question from the current page.
- **Grounded company research** — **Ask Assistant** on a company record prepares first-call questions from the saved company facts, with public sources and research dates when available.
- **Editable outreach drafts** — **Draft outreach** on the company overview opens an editable opt-in sequence. Saving creates a draft with zero recipients, and a draft changed elsewhere reports the conflict.

These features need a server running the same OpenGTM revision or later.

## Install

- **Android 7.0 or later** — download the preview APK and open it on your phone. This is a release-mode APK signed with a development certificate for sideload testing. Each preview has its own certificate, so uninstall an earlier preview before installing this one. A future production certificate will also require a fresh install. The unsigned Android App Bundle is for maintainers who need to apply their own upload signature.
- **iOS Simulator** — on a Mac with Xcode, extract the ZIP, boot a simulator and run `xcrun simctl install booted /path/to/App.app`. The simulator build runs in Xcode.
- **iPhone and iPad** — the unsigned Xcode archive is for maintainers who sign and export it with their own team. It cannot be installed as downloaded.

Open **Connect to a server** and enter your OpenGTM HTTPS origin. See the [native guide](https://github.com/debpalash/OpenGTM/blob/mobile-v0.1.21/apps/native/README.md) for server configuration. Compare downloads with the attached SHA256SUMS.txt.
