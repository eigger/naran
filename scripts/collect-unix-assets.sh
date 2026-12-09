#!/usr/bin/env bash
# Collect the macOS/Linux Tauri bundles into out/release-unix with release asset names, and write
# out/release-unix/platforms.json: the "platforms" fragment of latest.json for this OS.
# Usage: scripts/collect-unix-assets.sh macos|linux <version> <owner/repo>
set -euo pipefail

os="${1:?os (macos|linux)}"; ver="${2:?version}"; repo="${3:?owner/repo}"
root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$root/out/release-unix"
base="https://github.com/$repo/releases/download/v$ver"
rm -rf "$dest"; mkdir -p "$dest"

# Exactly one match under the Cargo target dir(s), otherwise fail loudly.
pick() {
  local pattern="$1" found
  found="$(find "$root/target" "$root/app/src-tauri/target" -type f -path '*/release/bundle/*' -name "$pattern" 2>/dev/null | sort -u || true)"
  [ -n "$found" ] || { echo "Bundle not found: $pattern" >&2; exit 1; }
  [ "$(printf '%s\n' "$found" | wc -l)" -eq 1 ] || { echo "Several bundles match $pattern:" >&2; echo "$found" >&2; exit 1; }
  printf '%s' "$found"
}
put() { cp "$1" "$dest/$2"; echo "$2"; }
entry() { # <platform key> <asset name> <sig file>
  jq -n --arg k "$1" --arg url "$base/$2" --arg sig "$(tr -d '\r\n' < "$3")" '{($k): {signature: $sig, url: $url}}'
}

case "$os" in
  macos)
    name="Naran-$ver-macos-universal"
    app="$(pick 'Naran.app.tar.gz')"
    put "$(pick "Naran_${ver}_universal.dmg")" "$name.dmg"
    put "$app" "$name.app.tar.gz"
    put "$app.sig" "$name.app.tar.gz.sig"
    # One universal bundle serves both architectures.
    jq -s 'add' \
      <(entry darwin-aarch64 "$name.app.tar.gz" "$app.sig") \
      <(entry darwin-x86_64 "$name.app.tar.gz" "$app.sig") > "$dest/platforms.json"
    ;;
  linux)
    name="Naran-$ver-linux-x86_64"
    ai="$(pick 'Naran_*_amd64.AppImage')"
    put "$ai" "$name.AppImage"
    put "$ai.sig" "$name.AppImage.sig"
    put "$(pick 'Naran_*_amd64.deb')" "$name.deb"
    put "$(pick 'Naran-*.x86_64.rpm')" "$name.rpm"
    entry linux-x86_64 "$name.AppImage" "$ai.sig" > "$dest/platforms.json"
    ;;
  *) echo "Unknown os: $os" >&2; exit 1 ;;
esac
