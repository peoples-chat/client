# peoples.chat (noise-migration): notes for agents

A private messenger for iOS, Android, macOS, Windows and Linux, translated from the White Noise apps to React,
TypeScript and Rust on MDK (`marmot-app`, v0.19.0). Read [README.md](README.md) and [NOTICE.md](NOTICE.md).

## Rules
- Start from scratch: take nothing from `main` or any other peoples.chat code.
- Behaviour follows White Noise (`~/factory/repos/marmot-protocol/`, map in `~/factory/design/WHITENOISE-MAP.md`).
  Looks and layout follow the design (`~/factory/design/INVENTORY.md` and `project/`).
  Where they disagree, do what White Noise does and list it under `## Differences` in the PR.
- Every screen works at phone width (390 px) and desktop width (1280 px), in light and dark.
- No White Noise name, logo or artwork. The launcher icon is in `design/assets/`; the in-app logo is the design's.
- Translated files start with `SPDX-License-Identifier: AGPL-3.0-only` and a line naming their White Noise source file.
- User-visible text goes through the translation layer, English first.

## Architecture
- `src-tauri/`: Tauri 2 shell and Rust back end. All protocol state lives in `marmot-app`; the back end is a thin,
  typed layer over it (commands, events, error mapping), as White Noise's UniFFI layer is for its apps.
- `src/`: React + TypeScript + Vite. Shows state and sends commands. `src/backend/` is the only place that talks to
  Tauri; it has a fake with the same interface, so every screen runs in a plain browser.

## Conventions
- npm and node, never bun or pnpm. Rust toolchain pinned in `rust-toolchain.toml`.
- `cargo fmt`, clippy with `-D warnings`, and `tsc` must be clean.
- Select UI elements in tests by `data-testid`. Add the testid when you add the test.
- Screenshots: from the browser build with the fake back end, at both widths, light and dark, in `evidence/<issue>/`.
- No new dependency without a reason in the PR body.

## Definition of done
1. `npm run verify` is green (it stamps `.factory/verified`; the Stop hook checks it). Loop on `npm run verify:quick`.
2. Every acceptance criterion has a test.
3. The screenshots the issue asks for are on the `evidence` branch under `evidence/<issue>/` and linked in the PR.
4. The PR is against `noise-migration`, starts with `Closes #<issue>`, maps criteria to tests and screenshots, names the
   White Noise source files, and has `## Differences` (or "none").

## Never touch
Signing config, `.github/`, `CLAUDE.md`, `.claude/`, `scripts/hooks/`, `scripts/verify.sh`, other issues' branches.
