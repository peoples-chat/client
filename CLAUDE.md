# peoples.chat: notes for agents

A private messenger for iOS, Android, macOS, Windows and Linux, translated from the White Noise apps to React,
TypeScript and Rust on MDK (`marmot-app`, v0.24.0). Read [README.md](README.md) and [NOTICE.md](NOTICE.md).

## Rules
- `main` is this app since 2026-12-05 (#260). The earlier proof of concept is only in git history: take code from it only
  when Brian says so, as for the radio.
- Behaviour starts from White Noise (`~/factory/repos/marmot-protocol/`, map in `~/factory/design/WHITENOISE-MAP.md`).
  Looks, movement and wording follow the brand guide, [docs/brand.md](docs/brand.md). Where things are and what they do
  follow the design (`~/factory/design/INVENTORY.md` and `project/`), as the UI review of 2026-12-08 revised it.
  `docs/invite-links.md` wins over the review.
  Where White Noise and the design disagree, follow the design, unless White Noise's behaviour is needed to stay
  compatible with other Marmot apps. List each difference, and why, under `## Differences` in the PR.
- Decisions already made, with their reasons, are in `docs/designs/DECISIONS.md`. Don't reopen them without a new reason.
- The code is the truth about what the app does. Don't add Markdown that describes it. A choice that looks like a mistake
  but is deliberate gets a test, or a comment beside the code that gives the reason.
- **Read [docs/brand.md](docs/brand.md) before you add or change anything a person sees**: colour, surface, text, icon,
  picture, movement or wording. It wins over the older design and over habit. `src/styles/brand.test.ts` checks part of it:
  when it fails, change the design, not the test. Go through "Before you say it is done" there before you finish.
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
4. The PR is against `main`, starts with `Closes #<issue>`, maps criteria to tests and screenshots, names the
   White Noise source files, and has `## Differences` (or "none").

## Never touch
Signing config, `.github/`, `CLAUDE.md`, `.claude/`, `scripts/hooks/`, `scripts/verify.sh`, other issues' branches.
