#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Installs the tools the build needs into .tools/ (macOS, Linux, and Windows in Git Bash). Safe to run again: it does
# nothing when all is there.
#
# Odin: MDK's marmot-markdown crate compiles an Odin library, and its build.rs accepts one compiler only. Version, commit
# and checksums are those of scripts/install-odin.sh in MDK v0.22.0 (MIT), the same as in v0.19.0. Change them together with the MDK tag.
set -euo pipefail
cd "$(dirname "$0")/.."

version=dev-2026-10
commit=84bc3fc
extension=tar.gz
exe=""
curl_options=()
case "$(uname -s):$(uname -m)" in
  Darwin:arm64)
    platform=macos-arm64
    sha256=b276c6ac87c3eea17446a6ca9080089b6e9f492057fb773591775ee49d92a1cf ;;
  Linux:x86_64)
    platform=linux-amd64
    sha256=c3c8b095621fd0c75f7f73e3a0829f1b4d45324225f20ba11ed8dc4da310a8ab ;;
  Linux:aarch64|Linux:arm64)
    platform=linux-arm64
    sha256=99c43e9670a285901d6cfee5f56197b74c7d6f7c537b35ecba0c1b44ac2e4df8 ;;
  MINGW*:x86_64|MSYS*:x86_64)
    platform=windows-amd64
    sha256=b6b2e426a8b6f147b74ec7e18bef8df27cf40fe16193159df7ca09a0cc0c2011
    extension=zip
    exe=.exe
    # Windows fails the handshake when a revocation server is offline. The checksum still decides.
    curl_options=(--ssl-revoke-best-effort) ;;
  *)
    echo "setup: MDK pins no Odin build for $(uname -s)/$(uname -m)" >&2
    exit 1 ;;
esac

right_version() {
  local found
  found="$("$1" version 2>/dev/null)" || return 1
  [[ "$found" == *"version $version"* && "$found" == *":$commit"* ]]
}

if [[ -x ".tools/odin/odin$exe" ]] && right_version ".tools/odin/odin$exe"; then
  echo "setup: Odin $version is installed"
  exit 0
fi

asset="odin-$platform-$version.$extension"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
echo "setup: downloading $asset"
curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error --connect-timeout 15 --max-time 600 --retry 4 \
  ${curl_options[@]+"${curl_options[@]}"} \
  --output "$work/$asset" "https://github.com/odin-lang/Odin/releases/download/$version/$asset"

# Check the archive before unpacking or running anything from it.
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$work/$asset" | cut -d' ' -f1)"
else
  actual="$(shasum -a 256 "$work/$asset" | cut -d' ' -f1)"
fi
if [[ "$actual" != "$sha256" ]]; then
  echo "setup: $asset has checksum $actual, expected $sha256" >&2
  exit 1
fi

mkdir "$work/unpack"
if [[ "$extension" == zip ]]; then
  ODIN_ARCHIVE="$(cygpath -w "$work/$asset")" ODIN_UNPACK="$(cygpath -w "$work/unpack")" \
    powershell.exe -NoProfile -NonInteractive -Command \
      'Expand-Archive -LiteralPath $env:ODIN_ARCHIVE -DestinationPath $env:ODIN_UNPACK'
else
  tar -xzf "$work/$asset" -C "$work/unpack"
fi
root="$(dirname "$(find "$work/unpack" -maxdepth 2 -type f -name "odin$exe" | head -n 1)")"
if ! right_version "$root/odin$exe"; then
  echo "setup: the archive's compiler is not Odin $version at $commit" >&2
  exit 1
fi
mkdir -p .tools
rm -rf .tools/odin
mv "$root" .tools/odin
echo "setup: installed Odin $version in .tools/odin"
