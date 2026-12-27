#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fetch() {
  curl --fail --silent --show-error --max-time 180 --retry 2 "$@"
}

case "${1:-}" in
  desktop)
    fetch 'https://api.github.com/repos/doublepi123/cox/releases?per_page=100' -o "$work/releases.json"
    ruby scripts/update.rb desktop "$work/releases.json"
    ;;
  cli)
    fetch 'https://registry.npmjs.org/@doublepi123%2fcox/latest' -o "$work/npm.json"
    version=$(jq -er '.version | select(test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))' "$work/npm.json")
    fetch "https://registry.npmjs.org/@doublepi123/cox/-/cox-$version.tgz" -o "$work/cox.tgz"
    ruby scripts/update.rb cli "$work/npm.json" "$work/cox.tgz"
    ;;
  *) echo "Usage: bash scripts/update.sh desktop|cli" >&2; exit 2 ;;
esac
