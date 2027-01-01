#!/usr/bin/env bash
# The single definition of "works": agents, the Stop hook, the merge check and CI run this.
# scripts/verify.sh          every layer, then writes HEAD to .factory/verified
# scripts/verify.sh --quick  without the browser tests and the production build
# scripts/verify.sh --plan   only says which layers would run
# VERIFY_BASE=<ref> (set for factory workers and the merge check): leaves out the layers that no file changed since <ref> can
# affect. CI and the nightly check of the branch never set it: they run every layer.
# VERIFY_BROWSER=lean (factory workers only): the browser tests in two of their four projects.
set -euo pipefail
cd "$(dirname "$0")/.."
quick=0; [[ "${1:-}" == "--quick" ]] && quick=1
step() { echo; echo "==> $*"; }

rust=1; browser=1
if [[ -n "${VERIFY_BASE:-}" ]] && base=$(git merge-base HEAD "$VERIFY_BASE" 2>/dev/null); then
  changed=$( { git diff --name-only --no-renames "$base"; git ls-files --others --exclude-standard; } | sort -u )
  # A layer is left out only when every changed file is known not to matter to it; anything unknown runs both.
  # The bindings are generated from Rust and checked by a Rust test.
  if ! grep -qvE '^(src/|tests/browser/|docs/|design/|index\.html$|[^/]+\.md$)' <<<"$changed" &&
     ! grep -qE '^src/backend/bindings' <<<"$changed"; then rust=0; fi
  if ! grep -qvE '^(src-tauri/(src|tests)/|src-tauri/Cargo\.(toml|lock)$|plugins/|docs/|rust-toolchain\.toml$|[^/]+\.md$)' <<<"$changed"; then browser=0; fi
  echo "verify: changed since $VERIFY_BASE: $(grep -c . <<<"$changed" || true) files"
fi
(( rust )) || echo "verify: leaving out Rust lints and tests: nothing they cover changed"
(( browser )) || echo "verify: leaving out the build and the browser tests: nothing they cover changed"
if [[ "${1:-}" == "--plan" ]]; then echo "rust=$rust browser=$browser"; exit 0; fi

[[ -x scripts/setup.sh ]] && { step "Setup"; scripts/setup.sh; }
step "Rust format";     cargo fmt --all --check --manifest-path src-tauri/Cargo.toml
if (( rust )); then
  step "Rust clippy";     cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
  step "Rust tests";      npm run test:rust
fi
step "Type check";      npm run check
step "Front-end tests"; npm run test
if (( quick == 0 && browser )); then
  step "Front-end build"; npm run build
  if [[ "${VERIFY_BROWSER:-}" == "lean" ]]; then
    # The factory's workers: two of the four width and theme projects; the merge check and CI run all four.
    step "Browser tests (fake back end, phone light and desktop dark only: VERIFY_BROWSER=lean)"
    npm run test:browser -- --project=phone-light --project=desktop-dark
  else
    step "Browser tests (fake back end, both widths, light and dark)"; npm run test:browser
  fi
fi
# The dev host is the real core behind the front end: it runs when either side changed.
if (( quick == 0 && (rust || browser) )); then
  step "Host tests (the browser tests against the dev host)"; npm run test:host
fi
mkdir -p .factory
if (( quick == 0 )); then git rev-parse HEAD > .factory/verified; fi
echo; echo "verify: all steps passed$( ((quick)) && echo ' (quick)' || true)$( ((rust && browser)) || echo ' (layers left out: see the top)')"
