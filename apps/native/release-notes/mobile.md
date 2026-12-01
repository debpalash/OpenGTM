OpenGTM Mobile 0.1.22 connects to an OpenGTM workspace over HTTPS. Every artifact was built by the repository's Native app previews workflow.

## What's new since 0.1.20

- **Stay signed in** across restarts, and sign out or revoke the phone from **Settings → Devices**.
- **Pair with a computer** — sign in with a one-time code in place of your password. Confirm the server address shown before you continue: a pairing link from someone else signs the phone into their account.
- **Drafts through lost connectivity** — outreach drafts are kept on the phone and conflicting changes are shown for review. Other actions need a connection.
- **Links** — `opengtm://` links open the matching screen.
- **Notifications** work only in apps built with your own Firebase or APNs credentials. These previews contain none.
- **Quick chat**, **grounded company research** and **editable outreach drafts** from the web workspace.

These features need an OpenGTM v4.0.0 server or later.

## Install

- **Android 7.0 or later** — download the preview APK and open it on your phone. This is a release-mode APK signed with a development certificate for sideload testing. Each preview has its own certificate, so uninstall an earlier preview before installing this one. A future production certificate will also require a fresh install. The unsigned Android App Bundle is for maintainers who need to apply their own upload signature.
- **iOS Simulator** — on a Mac with Xcode, extract the ZIP, boot a simulator and run `xcrun simctl install booted /path/to/App.app`. The simulator build runs in Xcode.
- **iPhone and iPad** — the unsigned Xcode archive is for maintainers who sign and export it with their own team. It cannot be installed as downloaded.

Open **Connect to a server** and enter your OpenGTM HTTPS origin. See the [native guide](https://github.com/debpalash/OpenGTM/blob/mobile-v0.1.22/apps/native/README.md) for server configuration. Compare downloads with the attached SHA256SUMS.txt.
