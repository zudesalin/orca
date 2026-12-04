#!/bin/bash
# Local WeCom-tab build: re-signs a whole Orca.app, inside out, with one stable self-signed identity,
# so the app's designated requirement (identifier + this certificate) survives every rebuild and
# macOS keeps its privacy grants. Each item keeps its own identifier and entitlements.
#
# The hardened runtime is dropped on purpose: without a Team ID its library validation would refuse
# to load Electron Framework into the main executable.
#
# usage: resign-app.sh <Orca.app> <identity sha1> <keychain> <keychain password file>
set -euo pipefail

app="${1:?Orca.app path}"
identity="${2:?signing identity sha1}"
keychain="${3:?keychain path}"
password_file="${4:?keychain password file}"

security unlock-keychain -p "$(cat "$password_file")" "$keychain"

targets="$(mktemp)"
trap 'rm -f "$targets"' EXIT

# Every Mach-O file, plus every nested bundle, plus the app itself.
find "$app" -type f -print0 | xargs -0 file | grep 'Mach-O' | sed -E 's/( \(for architecture [^)]*\))?:[[:space:]]+Mach-O.*$//' | sort -u >"$targets"
find "$app" -mindepth 1 \( -name '*.app' -o -name '*.framework' \) -type d >>"$targets"
echo "$app" >>"$targets"

# Deepest paths first, so whatever a bundle seals is already signed.
count=0
while IFS= read -r target; do
  codesign --force --sign "$identity" --keychain "$keychain" \
    --preserve-metadata=identifier,entitlements "$target" 2>/dev/null ||
    codesign --force --sign "$identity" --keychain "$keychain" \
      --preserve-metadata=identifier,entitlements "$target"
  count=$((count + 1))
done < <(awk '{ print gsub("/", "/") "\t" $0 }' "$targets" | sort -t$'\t' -k1,1nr -k2,2 | cut -f2- | awk '!seen[$0]++')

codesign --verify --deep --strict "$app"
echo "[wecom-resign] signed $count items; $(codesign -d -r- "$app" 2>&1 | grep designated)"
