#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Builds MeshCore's companion firmware with the add-on beside it. Needs PlatformIO (`pio`).
# build.sh [environment]   one of platformio.local.ini's, by default peoples_wio_tracker_l1
set -euo pipefail
cd "$(dirname "$0")"
meshcore=0ec908371c9e3e6c9244edff323990cfcf794a88 # 10 December 2026, companion v1.19.0
environment="${1:-peoples_wio_tracker_l1}"
mkdir -p build
if [[ ! -d build/MeshCore ]]; then git clone --quiet https://github.com/meshcore-dev/MeshCore build/MeshCore; fi
git -C build/MeshCore checkout --quiet "$meshcore"
ln -sfn "$PWD" build/MeshCore/peoples-addon
ln -sf peoples-addon/platformio.local.ini build/MeshCore/platformio.local.ini
cd build/MeshCore
if [[ "$environment" == peoples_heltec_v3 ]]; then
  pio run -e "$environment"
else
  pio run -e "$environment" -t create_uf2
  echo "Built $PWD/.pio/build/$environment/firmware.uf2"
fi
