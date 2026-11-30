#!/usr/bin/env bash
# Checks the Linux packages in release/ on a disposable Debian or Ubuntu machine. Installs the deb.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
image="$PWD/release/OpenGTM-$version-Linux-x86_64.AppImage"
package="$PWD/release/OpenGTM-$version-Linux-amd64.deb"
metadata=release/latest-linux.yml
ls -l release
test -f "release/OpenGTM-$version-Linux-x64.tar.gz"

# An installed AppImage reads this file from the release and compares its download with the digest.
cat "$metadata"
grep -qx "version: $version" "$metadata"
grep -qx "path: OpenGTM-$version-Linux-x86_64.AppImage" "$metadata"
test "$(openssl dgst -sha512 -binary "$image" | base64 -w0)" = "$(awk '/^sha512:/ { print $2 }' "$metadata")"
grep -q "provider: generic" release/linux-unpacked/resources/app-update.yml
npx --no-install asar list release/linux-unpacked/resources/app.asar | grep -q "electron-updater.package.json"

check_entry() {
  cat "$1"
  desktop-file-validate "$1"
  grep -qx "Name=OpenGTM" "$1"
  grep -qx "Icon=opengtm-desktop" "$1"
  grep -qx "StartupWMClass=opengtm-desktop" "$1"
  grep -qx "Categories=Office;" "$1"
}

sudo apt-get install -y --no-install-recommends desktop-file-utils xvfb "$package"
entry=/usr/share/applications/opengtm-desktop.desktop
check_entry "$entry"
grep -q "^Exec=/opt/OpenGTM/opengtm-desktop " "$entry"
test -x /opt/OpenGTM/opengtm-desktop
test "$(cat /opt/OpenGTM/resources/package-type)" = deb
test -s /usr/share/icons/hicolor/512x512/apps/opengtm-desktop.png

work=$(mktemp -d)
chmod +x "$image"
(cd "$work" && "$image" --appimage-extract >/dev/null)
check_entry "$work/squashfs-root/opengtm-desktop.desktop"
test -s "$work/squashfs-root/opengtm-desktop.png"

# The installed app must still be running after it has opened its first window.
status=0
xvfb-run -a timeout 25 opengtm-desktop "--user-data-dir=$work/profile" || status=$?
test "$status" = 124
