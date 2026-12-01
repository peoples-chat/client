#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# cargo with the environment MDK's build needs. tauri.conf.json's `build.runner` names it: a runner is one executable.
exec node "$(dirname "$0")/with-tools.ts" cargo "$@"
