# peoples.chat

A private messenger for iOS, Android, macOS, Windows and Linux, compatible with White Noise and other Marmot apps.
Built with Tauri 2, React, TypeScript and Rust on [MDK](https://github.com/marmot-protocol/mdk).

With [mise](https://mise.jdx.dev): `mise trust && mise install && mise run setup`, then

| Command | What runs |
| --- | --- |
| `mise run dev` | The front end in a browser, with the fake back end |
| `mise run dev:desktop` | The app on this computer |
| `mise run dev:ios` | The app in an iOS simulator |
| `mise run dev:android` | The app on a connected Android phone or in an emulator |
| `mise run verify:quick` | Formatting, lints, types and tests |

Without it: Node 24 or later, `npm install && scripts/setup.sh`, and `npm run` in place of `mise run`.

What to install, choosing a device, and usual failures: [docs/development.md](docs/development.md). How it is built:
[docs/architecture.md](docs/architecture.md).

This branch is a new app, translated from the White Noise apps (see [NOTICE.md](NOTICE.md)) with its own design. It shares
no code with the proof of concept on `main`. AGPL-3.0.
