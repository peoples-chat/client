#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Installs Node, with npm and npx, for a CI runner, checksum-verified: scripts/install-node.sh /absolute/directory
# In a GitHub job it also puts the programs on the PATH of the next steps.
# The version is in .node-version; the checksums are those of https://nodejs.org/dist/v<version>/SHASUMS256.txt. Change
# them together.
set -euo pipefail

if [[ $# != 1 || "$1" != /* ]]; then
  echo "usage: scripts/install-node.sh /absolute/directory" >&2
  exit 2
fi
destination="$1"
version="$(tr -d '[:space:]' < "$(dirname "$0")/../.node-version")"
extension=tar.gz
bin=bin
curl_options=()
case "$(uname -s):$(uname -m)" in
  Darwin:arm64)
    platform=darwin-arm64
    sha256=ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd ;;
  Linux:x86_64)
    platform=linux-x64
    sha256=061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2 ;;
  MINGW*:x86_64|MSYS*:x86_64)
    platform=win-x64
    sha256=e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f
    extension=zip
    bin=.
    # Windows fails the handshake when a revocation server is offline. The checksum still decides.
    curl_options=(--ssl-revoke-best-effort) ;;
  *)
    echo "install-node: no checksum for $(uname -s)/$(uname -m)" >&2
    exit 1 ;;
esac

name="node-v$version-$platform"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error --connect-timeout 15 --max-time 600 --retry 4 \
  ${curl_options[@]+"${curl_options[@]}"} \
  --output "$work/$name.$extension" "https://nodejs.org/dist/v$version/$name.$extension"

# Check the archive before unpacking or running anything from it.
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$work/$name.$extension" | cut -d' ' -f1)"
else
  actual="$(shasum -a 256 "$work/$name.$extension" | cut -d' ' -f1)"
fi
if [[ "$actual" != "$sha256" ]]; then
  echo "install-node: $name has checksum $actual, expected $sha256" >&2
  exit 1
fi

if [[ "$extension" == zip ]]; then
  NODE_ARCHIVE="$(cygpath -w "$work/$name.zip")" NODE_UNPACK="$(cygpath -w "$work")" \
    powershell.exe -NoProfile -NonInteractive -Command \
      'Expand-Archive -LiteralPath $env:NODE_ARCHIVE -DestinationPath $env:NODE_UNPACK'
else
  tar -xzf "$work/$name.tar.gz" -C "$work"
fi
mkdir -p "$destination"
cp -R "$work/$name/." "$destination/"

programs="$destination/$bin"
if [[ -n "${GITHUB_PATH:-}" ]]; then
  if [[ "$extension" == zip ]]; then cygpath -w "$programs" >> "$GITHUB_PATH"; else echo "$programs" >> "$GITHUB_PATH"; fi
fi
echo "install-node: $("$programs/node" --version) in $destination"
