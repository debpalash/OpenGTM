---
title: Install the mobile app
description: Sideload the OpenGTM Android preview or run the iOS Simulator build, then connect it to your OpenGTM server over HTTPS.
sidebar:
  order: 2
---

The mobile apps show the OpenGTM workbench on a phone. They always connect to
an OpenGTM server: there is no backend on the phone. Offline, the app shows kept
data and holds outreach drafts; other actions need a connection. The builds are
previews and are not in an app store. Read the
[support matrices](/desktop-mobile/support/) before you rely on one.

## Download

Open the [OpenGTM Mobile releases](https://github.com/debpalash/OpenGTM/releases?q=OpenGTM+Mobile&expanded=true)
and take the newest one. Each release lists its files, their signing status and
a `SHA256SUMS.txt`.

| Device | File to download |
| --- | --- |
| Android 7.0 or later | The Android preview APK |
| iOS Simulator on a Mac with Xcode | The iOS Simulator ZIP |

## Android

1. Download the preview APK on the phone, or copy it there.
2. Open it and allow your browser or file manager to install apps when Android
   asks.
3. Open OpenGTM, choose **Connect to a server** and enter your server's HTTPS
   origin.

The APK is a release build signed with a development certificate, for sideload
testing. A later build signed with a production certificate will not install
over it: you will need to uninstall the preview first. The release also carries
an unsigned Android App Bundle for maintainers who apply their own upload
signature.

## iOS

To run the Simulator build on a Mac with Xcode, extract the
ZIP, boot a simulator and install the app:

```bash
xcrun simctl install booted /path/to/App.app
```

There is no installable build for a physical iPhone or iPad. The release carries
an unsigned Xcode archive to sign and export with your own team. You can also
clone the repository, open `apps/native/ios/App/App.xcodeproj` in Xcode, select
your signing team and build the App scheme.

## Pair with a computer instead

If you are already signed in on a desktop or in a browser at your server's HTTPS
address, open **Settings → Devices → Pair a phone** there. Scan the QR code with
the phone's camera app and open it in OpenGTM, or choose **Pair with a
computer** in the app and type the server address and code. Compare the six-digit
number on both screens and approve on the computer. This needs a server and an
app from v4.0.0 or later.

## What the server needs

- **A reachable HTTPS address.** `localhost` on a phone is the phone itself.
  Use the hostname your reverse proxy serves.
- **CORS, if you restrict it.** Add the app's origin to the server's
  comma-separated `CORS_ORIGINS`: `https://localhost` for Android and
  `capacitor://localhost` for iOS.
- **A proxy that passes** API requests, events and WebSocket upgrades.

To set up a server, follow [Quickstart (Docker)](/getting-started/quickstart/#server),
or install one from the desktop app with **Install on a server via SSH**
([desktop install](/desktop-mobile/install-desktop/#choose-a-backend)).
