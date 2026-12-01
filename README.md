# peoples.chat

A private messenger for iOS, Android, macOS, Windows and Linux, compatible with White Noise and other Marmot apps.
Built with Tauri 2, React, TypeScript and Rust on [MDK](https://github.com/marmot-protocol/mdk).

`npm install && scripts/setup.sh`, then

| Command | What runs |
| --- | --- |
| `npm run dev` | The front end in a browser, with the fake back end |
| `npm run dev:desktop` | The app on this computer |
| `npm run dev:ios` | The app in an iOS simulator |
| `npm run dev:android` | The app on a connected Android phone or in an emulator |

What to install, choosing a device, and usual failures: [docs/development.md](docs/development.md). How it is built:
[docs/architecture.md](docs/architecture.md).

This branch is a new app, translated from the White Noise apps (see [NOTICE.md](NOTICE.md)) with its own design. It shares
no code with the proof of concept on `main`. AGPL-3.0.
