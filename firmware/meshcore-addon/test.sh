#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Tests the add-on's core on this computer. Needs g++ and PlatformIO (`pio`), which fetches the cipher library MeshCore uses.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build/libraries
crypto=build/libraries/Crypto
[[ -d "$crypto" ]] || pio pkg install --silent --global --storage-dir build/libraries --library "rweather/Crypto@0.4.0"
g++ -std=c++17 -Wall -Wextra -g -O1 -fsanitize=address,undefined -isystem "$crypto" core/*.cpp test/core_test.cpp \
  "$crypto"/{ChaChaPoly,ChaCha,Poly1305,Crypto,AuthenticatedCipher,Cipher,BigNumberUtil}.cpp -o build/core_test
build/core_test
