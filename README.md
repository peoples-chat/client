<img src="design/assets/logo-152.png" alt="peoples.chat" width="76">

# peoples.chat

**The messenger that keeps working even when the internet does not.**

Chats, groups, media and calls, end-to-end encrypted, built on open protocols with no lock-in. When the network goes
dark, the same chat moves onto a small LoRa radio paired with your phone, and your text travels hop by hop through a
mesh that volunteers run.

- **Resilience.** No central server holds your messages or your identity, and it works without internet.
- **Sovereignty.** No phone number and no account to lose. No company owns your data or your social graph.
- **Conviviality.** Open protocols any app can build on: it talks with White Noise and other Marmot apps.

Built from open parts: [Nostr](https://nostr.com) identity, MLS encryption through
[Marmot](https://github.com/marmot-protocol), public relays and the [MeshCore](https://meshcore.io) radio mesh.
More at [peoples.chat](https://peoples.chat).

## Quick start

With [mise](https://mise.jdx.dev), in a checkout:

```sh
mise trust && mise install && mise run setup
mise run dev:desktop
```

| Command | What runs |
| --- | --- |
| `mise run dev:desktop` | The app on this computer, with the real back end |
| `mise run dev` | The front end in a browser, with the fake back end, at http://localhost:1420 |
| `mise run dev:ios` | The app in an iOS simulator |
| `mise run dev:android` | The app on a connected Android phone or in an emulator |
| `mise run verify:quick` | Formatting, lints, types and tests |
| `mise run verify` | The same, with the production build and the browser tests |

Without mise: Node 24 or later, `npm install && scripts/setup.sh`, and `npm run` in place of `mise run`.

The browser needs Node only. The app also needs [rustup](https://rustup.rs) and the platform's tools (Xcode, Android
Studio, or the Linux and Windows packages). What to install, choosing a device and usual failures:
[docs/development.md](docs/development.md).

## Status

Version 0.1.5, an early preview. [CHANGELOG.md](CHANGELOG.md) has the details.

| | |
| --- | --- |
| Platforms | macOS, Windows, Linux and Android 8 or later. iOS 18 runs in the simulator; iPhone builds need Apple signing |
| Chats | With one person and in groups: replies, reactions, edits, threads, polls, photos, videos, files, voice messages, stickers, search, disappearing messages, linking devices by QR code, remote signers (NIP-46) |
| Calls | Voice and video with one person, and a call log. A call rings only while the app is open, some networks cannot connect (no TURN relay yet), and the Windows app has no calls yet |
| Radio | Plain text in chats with one person, through a MeshCore radio on Bluetooth or USB. Groups and Meshtastic come later, and the packet format awaits a security review |
| Not yet | Group calls, push notifications while the app is closed, recovery through people you trust (a [proposal](docs/recovery-protocol.md)) |

## Architecture

One Tauri 2 app: a React front end in the system web view, and a Rust back end over
[MDK](https://github.com/marmot-protocol/mdk)'s `marmot-app`, which implements the Marmot protocol.

```
┌────────────────────────────┐                    ┌────────────────────────────┐
│ Front end: src/            │  typed commands    │ Back end: src-tauri/       │
│ React, TypeScript, Vite    │ ─────────────────▶ │ Rust on Tauri 2            │
│ in the system web view     │                    │ commands, events, errors   │
│                            │ ◀───────────────── │              │             │
│ screens ─▶ src/backend/    │  events and live   │ marmot-app (MDK)           │
│ view state only            │  subscriptions     │ all protocol state         │
└────────────────────────────┘                    └──────────────┬─────────────┘
                                                                 │
        ┌──────────────────┬──────────────────┬──────────────────┼──────────────────┐
        ▼                  ▼                  ▼                  ▼                  ▼
 Local storage      Nostr relays       Blossom servers    MeshCore radio     Call peer
 SQLCipher, keys    MLS messages,      encrypted          text over LoRa,    audio and video,
 in the keychain    profiles           attachments        Bluetooth or USB   peer to peer
```

### Stack

| Layer | Technology | Purpose |
| --- | --- | --- |
| Shell | Tauri 2 | One code base for five platforms, in the system's own web view |
| Front end | React 19, TypeScript, Vite | The screens. Own design system (`src/ui/`, `src/styles/tokens.css`), no CSS framework |
| Boundary | tauri-specta | Generates `src/backend/bindings.ts` from the Rust commands and events |
| Back end | Rust (edition 2024), Tokio | A thin, typed layer: commands, events, error mapping |
| Protocol | `marmot-app`, MDK v0.24.0 | MLS groups over Nostr: accounts, messages, storage, relays |
| Storage | SQLite with SQLCipher, the platform keychain | Encrypted data on the device, and the account keys |
| Calls | Google's libwebrtc, through LiveKit's `libwebrtc` crate | One media engine in Rust for every platform, not the web view's |
| Radio | `meshcore-rs` | MeshCore's companion protocol over Bluetooth and USB serial |
| Phones | Swift and Kotlin in `plugins/` | App lock, share sheet, notifications, the system's call screen, Bluetooth radios, Android's background connection |
| Tests | Vitest, Playwright, cargo-nextest | See [Testing](#testing) |

### How a message travels

1. A screen calls `useBackend().commands.…`. In the app that is `src/backend/tauri.ts`; in a plain browser it is the
   fake in `src/backend/fake/`, which answers from memory.
2. The command arrives in its area's module in `core/crates/domain/src/api/`, which leases the one `marmot-app` runtime
   (`core/crates/marmot/src/runtime/`) and calls it.
3. `marmot-app` encrypts the message with MLS, stores it, and publishes it to the account's relays. Attachments go
   encrypted to a Blossom server.
4. What changed comes back as events and live subscriptions: windows over the chat list and the open conversation.
5. When no relay can be reached, a plain text in a chat with one person is sealed with that chat's radio key and sent
   through the paired radio. The receiver rebuilds the same message id, so the relay copy that follows replaces the
   radio one instead of doubling it.

A call has no server of its own. Offer and answer travel as encrypted messages in the chat, and audio and video then
go directly between the two devices. Each side checks the connection's certificate against the fingerprint that came
in the chat. A public STUN server helps find the path.

### Rules that hold it together

- **Protocol state lives in `marmot-app`.** The Rust side is a thin layer over it and the front end holds view state
  only. The one store beside it is the radio's, for what came by radio and has no relay copy yet.
- **`src/backend/` is the only place that talks to Tauri.** The fake has the same interface, so every screen runs and is
  tested in a plain browser.
- **Both sides stay in step.** A Rust test fails when `bindings.ts` is stale, and `npm run check` fails when the real or
  the fake back end lacks a command.
- **The web view reaches no network.** The release build's content security policy allows it the back end only; relays,
  media, link previews and calls are handled in Rust.
- **One place for the deployment.** Every relay, server and identifier is in `core/crates/marmot/src/runtime/deployment.rs`.
- **Every screen** works at phone width (390 px) and desktop width (1280 px), in light and dark, and takes its text
  from `src/i18n/`.

### Project structure

```
src/                    Front end
  app/                  The root: session, navigation, which screen is shown where
  shell/                The frame around every screen: rail, tab bar, list, main pane, details
  features/             One folder per feature: chats, conversation, groups, calls, radio, settings, …
  backend/              The boundary to Rust: generated bindings, the Tauri implementation, the fake
  ui/, styles/          The design system and its tokens
  i18n/                 The translation layer, English first
src-tauri/              Back end
  src/runtime/          The marmot-app runtime's start and end with the app
  src/launch.rs         Builds the core over the runtime with what this app has for it
  src/calls/            The phone's call screen
  src/radio/            The radio's ports on this device
  src/…/                Per area, what still names Tauri
  tests/                The app's start and link
  gen/                  The iOS and Android projects
plugins/                Tauri plugins for phones: phone, background, share, notify, call, radio, push (off)
core/crates/            The core library (docs/core-split/README.md): wire, rules, meshcore, calls, linking, media, marmot
  domain/               What the app does, area by area: identity, chats, conversation, media, calls, radio, …
                        Its one handle is Core (src/door.rs); what it asks of the app is in src/ports/;
                        the commands are src/api/, one table per area: the contract with the front end
                        tests/: two back ends over a relay on this machine
  tauri/                The core as Tauri has it: a command per entry, channels, events, schemes, bindings.ts
  fake-radio/           Fake MeshCore radios, for tests
calls-spike/            The spike the call engine came from, outside the app
tests/                  browser/: Playwright on the fake back end. e2e/: two people's apps
packaging/              Linux desktop files, and the check that opens a built package
scripts/                Setup, dev, verify, build and release
docs/                   One file per area
```

## Testing

`mise run verify` (`scripts/verify.sh`) is the single definition of "works": agents, the merge check and CI run it.

| Layer | Command | What it covers |
| --- | --- | --- |
| Rust | `npm run test:rust` | The back end, with two or more clients over an in-memory relay, fake radios and real call media |
| Front end | `npm test` | Components and the fake back end (Vitest), and the project's own configuration |
| Browser | `npm run test:browser` | Every screen on the fake back end (Playwright), at both widths, light and dark |
| End to end | `npm run test:e2e` | Two people's apps, each the real core in a program of its own, over a local relay. Not part of verify |
| Radio lab | `npm run verify:radio` | The radio fallback on real radios, see [docs/radio-lab.md](docs/radio-lab.md) |

## Releases

`.github/workflows/build.yml` builds macOS (Apple silicon and Intel), iOS, Windows, Linux and Android for a `v*` tag,
or when it is run by hand.

To release, type `/release` in [Claude Code](https://claude.com/claude-code). The skill

1. suggests the next version (patch, minor or major) and drafts the changelog entry from the commits since the last
   release, for you to accept or edit;
2. makes the branch `release/vX.Y.Z` from `origin/main`, sets the version in every file, writes `CHANGELOG.md` and
   `RELEASE_NOTES.txt`, and runs the checks;
3. asks before it pushes the branch, which you have reviewed and merged into `main`. A pull request that changes only
   the version, `RELEASE_NOTES.txt` and `CHANGELOG.md` gets the short verify (type checks and unit tests, a few
   minutes), not the hour of the full one;
4. asks again before it tags the merged commit and pushes the tag.

A tag alone is not enough: CI refuses a tag that is not the version in the files. By hand, the same steps are

```sh
npm run version -- 0.1.6             # on a release branch; then the changelog, and merge it into main
npm run version -- --check v0.1.6    # on the merged commit
git tag v0.1.6
git push origin v0.1.6
```

The tag builds every platform. A public GitHub release and the store uploads follow only when the repository variable
`PUBLISH_RELEASES` is `true`. The desktop builds are unsigned for now.
[docs/release/README.md](docs/release/README.md) has the jobs, the secrets and how to install a build by hand.

## Documentation

| | |
| --- | --- |
| [docs/development.md](docs/development.md) | Running the app, devices, ports, a local relay, where the keys are |
| [docs/architecture.md](docs/architecture.md) | Every folder with its own document; adding a command, an event or a screen |
| [docs/ipc.md](docs/ipc.md), [docs/runtime.md](docs/runtime.md) | The contract between the two sides, and the runtime's owner |
| [docs/calls.md](docs/calls.md) | Calls: signalling in the chat, the media engine, the phone's call screen |
| [docs/radio.md](docs/radio.md) | The radio fallback: transport, packet format, pairing |
| [docs/device-linking-protocol.md](docs/device-linking-protocol.md) | Linking devices without typing a key, for security review |
| [CLAUDE.md](CLAUDE.md) | The rules and the definition of done for changes, by agents and people |

## Origin and license

peoples.chat is translated from the White Noise apps (see [NOTICE.md](NOTICE.md)) with its own design. It is not White
Noise and not affiliated with its authors. The radio fallback comes from the earlier peoples.chat proof of concept.

[AGPL-3.0](LICENSE). Contact: ping@peoples.chat
