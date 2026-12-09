#!/usr/bin/env bash
# Merge the Windows latest.json with the macOS/Linux platform fragments into one latest.json.
# Usage: scripts/merge-latest-json.sh <version> <windows-latest.json> <output> <fragment.json>...
# Missing fragment files are skipped with a ::warning:: (preview platforms must not block Windows).
# The Windows entry is taken over unchanged. jq writes BOM-less UTF-8 (the updater cannot parse a BOM).
set -euo pipefail

ver="${1:?version}"; win="${2:?windows latest.json}"; out="${3:?output}"; shift 3
# Fragments of platforms whose job failed are absent: skip them with a warning annotation.
frags=()
for f in "$@"; do
  if [ -f "$f" ]; then frags+=("$f"); else echo "::warning::No latest.json entry for $(basename "$(dirname "$f")"): its build did not succeed, so it is left out."; fi
done

[ "$(jq -r .version "$win")" = "$ver" ] || { echo "Windows latest.json version differs from $ver." >&2; exit 1; }
jq -e '.platforms["windows-x86_64"].url and .platforms["windows-x86_64"].signature' "$win" >/dev/null \
  || { echo "windows-x86_64 entry missing in $win." >&2; exit 1; }

jq -s '.[0] as $w | .[0] + {platforms: (reduce .[1:][] as $f ($w.platforms; . + $f))}' "$win" ${frags[@]+"${frags[@]}"} > "$out"
# Every platform must carry a url and a non-empty signature.
jq -e '[.platforms[] | (.url | startswith("https://")) and (.signature | length > 0)] | all' "$out" >/dev/null \
  || { echo "Merged latest.json has an incomplete platform entry." >&2; exit 1; }
jq '.platforms | keys' "$out"
