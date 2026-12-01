#!/usr/bin/env bash
# The single definition of "works": agents, the Stop hook and CI run this.
# scripts/verify.sh          every layer, then writes HEAD to .factory/verified
# scripts/verify.sh --quick  without the browser tests and the production build (agents loop on this)
set -euo pipefail
cd "$(dirname "$0")/.."
quick=0; [[ "${1:-}" == "--quick" ]] && quick=1
step() { echo; echo "==> $*"; }

[[ -x scripts/setup.sh ]] && { step "Setup"; scripts/setup.sh; }
step "Rust format";     cargo fmt --all --check --manifest-path src-tauri/Cargo.toml
step "Rust clippy";     cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
step "Rust tests";      cargo test --manifest-path src-tauri/Cargo.toml
step "Type check";      bun run check
step "Front-end tests"; bun run test
if (( quick == 0 )); then
  step "Front-end build"; bun run build
  step "Browser tests (fake back end, both widths, light and dark)"; bun run test:browser
fi
mkdir -p .factory
if (( quick == 0 )); then git rev-parse HEAD > .factory/verified; fi
echo; echo "verify: all steps passed$( ((quick)) && echo ' (quick)' || true)"
