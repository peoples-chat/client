#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Installs bun for a CI runner, checksum-verified: scripts/install-bun.sh /absolute/directory
# The checksums are the `dist.integrity` of npm's @oven/bun-* packages: `bun pm view @oven/bun-linux-x64@1.4.5 dist`.
# Change the version, the three checksums and the version in .github/workflows together.
set -euo pipefail

if [[ $# != 1 || "$1" != /* ]]; then
  echo "usage: scripts/install-bun.sh /absolute/directory" >&2
  exit 2
fi
destination="$1"
version=1.4.5
exe=""
curl_options=()
case "$(uname -s):$(uname -m)" in
  Darwin:arm64)
    package=bun-darwin-aarch64
    sha512=4MIFXHmctH2EhAxLXm2/qxNtv17dFtLJylvaOCsrgq6KSqHTs6eW5YSrJjRbJxYUJaR901fsN8JfZOa+CsWpWQ== ;;
  Linux:x86_64)
    package=bun-linux-x64
    sha512=IWX9BELoGHAUtMonkeSaNaZwXzRk+oDw6Mk+HBFXd3KHYIBNBsIGRupMZPcgNoDbJpLu6gAJjIoIVPZtt1aJ1g== ;;
  MINGW*:x86_64|MSYS*:x86_64)
    package=bun-windows-x64
    sha512=FNvply651vcE/GHgNWz6mZvhmkwBuu8Hw54oNzA+CQog+HW+542rXQmZqNHRkFxazD9L3xi+iTtvO3engAgJfw==
    exe=.exe
    # Windows fails the handshake when a revocation server is offline. The checksum still decides.
    curl_options=(--ssl-revoke-best-effort) ;;
  *)
    echo "install-bun: no checksum for $(uname -s)/$(uname -m)" >&2
    exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error --connect-timeout 15 --max-time 600 --retry 4 \
  ${curl_options[@]+"${curl_options[@]}"} \
  --output "$work/bun.tgz" "https://registry.npmjs.org/@oven/$package/-/$package-$version.tgz"
actual="$(openssl dgst -sha512 -binary "$work/bun.tgz" | openssl base64 -A)"
if [[ "$actual" != "$sha512" ]]; then
  echo "install-bun: $package has checksum $actual, expected $sha512" >&2
  exit 1
fi
mkdir -p "$destination"
tar -xzf "$work/bun.tgz" -C "$work"
cp "$work/package/bin/bun$exe" "$destination/bun$exe"
chmod +x "$destination/bun$exe"
# Called as bunx, bun is bunx.
cp "$destination/bun$exe" "$destination/bunx$exe"
echo "install-bun: $("$destination/bun$exe" --version) in $destination"
