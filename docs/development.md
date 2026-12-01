# Running the app during development

| Command | What runs |
| --- | --- |
| `npm run dev` | The front end in a browser, with the fake back end, at http://localhost:1420 |
| `npm run dev:desktop` | The app on this computer |
| `npm run dev:ios` | The app in an iOS simulator (Mac only) |
| `npm run dev:android` | The app on a connected Android phone, or in an emulator |

All have live reload: a change in `src/` shows at once. The last three also rebuild and restart the app when Rust changes.
Stop them with Ctrl-C. They are development builds with the real back end. The simulator and the emulator stay open.

The three are `scripts/dev.ts`. It checks the tools below, chooses the device, and starts Tauri with the environment MDK's
build needs (`scripts/with-tools.ts`). A missing tool is one line that says what to install. Options for Tauri come after
`--`, as in `npm run dev:ios "iPhone 17" -- --no-watch`.

## What to install

For everything: [Node](https://nodejs.org) 24 or later, which has npm (CI uses the version in `.node-version`), then `npm install` in the checkout. That is enough for `npm run dev`.

For the app, also [rustup](https://rustup.rs) (it installs the toolchain in `rust-toolchain.toml` by itself) and
`scripts/setup.sh`, which puts the Odin compiler in `.tools/`. The first build takes many minutes, the next ones less.

| For | Install |
| --- | --- |
| macOS | Xcode, or its command line tools. Apple silicon only: MDK pins no Odin for Intel Macs |
| Linux, Windows | The packages in [release/desktop.md](release/desktop.md) |
| iOS simulator | Xcode, opened once, with an iOS 18 or later simulator (Settings > Components). `rustup target add aarch64-apple-ios-sim` |
| Android | Android Studio, with platform 37, platform-tools and the NDK named in `src-tauri/gen/android/app/build.gradle.kts` (SDK Manager, "Show package details"). For an emulator: one made in Device Manager. `rustup target add aarch64-linux-android`; for the emulator of an Intel or AMD computer `x86_64-linux-android` |

`ANDROID_HOME`, `NDK_HOME` and `JAVA_HOME` (JDK 17 or later) say where the Android tools are. Unset, the first is Android
Studio's usual folder, the second the project's NDK version in it, and the third, on a Mac, Android Studio's own Java.

## Choosing a device

### iOS simulator

```sh
npm run dev:ios                    # an iPhone that is running, else one with the newest iOS
npm run dev:ios "iPhone 16"        # by name, or by identifier
xcrun simctl list devices available
```

Only simulators with iOS 18 or later count, and never a connected iPhone: Tauri alone would choose that first, so
`scripts/simulator-only/` hides everything but the chosen simulator from it. `xcrun simctl shutdown <identifier>` stops one; the identifier is in the
command's first line.

### Android

```sh
npm run dev:android                # the one connected, else the first emulator
npm run dev:android "Pixel_9"      # by name
adb devices -l
emulator -list-avds
```

With several connected, name one. Tauri looks a name up itself: an emulator's is the one in `emulator -list-avds`, a
phone's is the one it shows over Bluetooth, or else its model.

A phone needs USB debugging: Settings > About phone > tap Build number seven times, then Developer options. The app reaches
the dev server through `adb reverse`, over the cable. The debug build refuses a server at another address (`--host`).

## Without public relays

The app contacts our relays, and an account made in it is published there. A debug build uses one relay on this computer
instead when `PEOPLES_CHAT_RELAY` names it:

```sh
npm run cargo -- run --manifest-path src-tauri/Cargo.toml --example relay          # a relay, until Ctrl-C
PEOPLES_CHAT_RELAY=ws://127.0.0.1:7777 npm run dev:desktop                         # in another terminal
SIMCTL_CHILD_PEOPLES_CHAT_RELAY=ws://127.0.0.1:7777 xcrun simctl launch booted chat.peoples.app
```

- It replaces every relay, the ones profiles are looked up on too, and turns off the media and picture servers.
- Only `ws://` or `wss://` with `localhost` or a loopback address. With anything else the app ends with a message, rather
  than go on with the public relays. The log names the relay it uses.
- The data and keys are apart from the usual ones: `development-relay` in the app's data folder and
  `chat.peoples.app.development` in the keychain. An account from one side is never opened with the other side's relays.
- The example relay (the tests' one; another port is its argument) keeps everything in memory. After a restart of it, start
  with a new account.
- The variable has to reach the app's process. On a simulator the `SIMCTL_CHILD_` form does that, for an app that is
  installed. Android starts apps without a variable from outside, so there it does not work.
- A release build does not look at it. `src-tauri/src/runtime/development.rs` has the rule and its tests.

`node scripts/plain-launches.ts <simulator>` starts the installed app ten times, as a user does, and says whether it stayed
up. It passes `PEOPLES_CHAT_RELAY` on, and no other variable. Use an account: without one MDK does much less at launch.

## A real iPhone

Not set up, and `npm run dev:ios` only chooses simulators. It needs, from a person with the Apple account:

1. A developer team, in `APPLE_DEVELOPMENT_TEAM` (its identifier) or chosen in Xcode.
2. The app id `chat.peoples.app` and the App Group `group.chat.peoples.app` registered to that team, or other ones in
   `src-tauri/gen/apple/Config/Shared.xcconfig`. The present ones are placeholders.
3. An Apple Development certificate on this Mac, and the phone in Developer Mode, paired and trusted.
4. `rustup target add aarch64-apple-ios`.

Then `npm run tauri -- ios dev --open` opens the project in Xcode, to run from there. Nothing of this was tried. Don't commit a team
or a profile. Store builds sign differently: [release/README.md](release/README.md).

## Usual failures

| What you see | What to do |
| --- | --- |
| `dev: …` | It says what to do. Nothing was started |
| `port 1420 is in use` | Another `npm run dev` runs, maybe in another checkout. Tauri would show that one's front end |
| The app ends with SIGBUS or SIGSEGV at once, on a thread `tokio-rt-worker` | A stack overflow. The app's own threads have the size in `src-tauri/src/executor.rs` ([runtime.md](runtime.md#threads)); a test's have `RUST_MIN_STACK` |
| Odin is not found, or a stack overflow in a test | The build was not started through the scripts. Use `npm run …`, not `npx tauri`. From Xcode or Android Studio: start it with `npm run tauri -- ios dev --open` or `android dev --open` |
| `npx tauri` fetches an old package | `npm install` first |
| The simulator's build fails in "Build Rust Code" | The cause is above that line, in cargo's output. In Xcode `npm` and `node` must be in the `PATH` |
| White or black page in the app | The dev server is not reachable. Look for Vite's error in the same terminal. A VPN or firewall can be in the way |
| `No application knows how to open URL devices://…` | Only the simulator's window did not open. The app runs; look with `xcrun simctl io booted screenshot screen.png`, or open Simulator from Xcode |
| `No code signing certificates found` | Nothing to do: a simulator needs none |
| The first start in a simulator takes minutes | A simulator with a new iOS prepares itself once |
| `unauthorized`, or no device | Unlock the phone, accept "Allow USB debugging", try another cable |
| `aarch64-linux-android-ranlib: command not found` | `NDK_HOME` was unset and the build not started with `npm run dev:android`. Set it |
| Changed `src-tauri/gen/apple/project.yml`, and nothing changed | See [its README](../src-tauri/gen/apple/README.md) |
| Files under `src-tauri/gen/` show in `git status` after a run | Restore them with `git checkout src-tauri/gen`, unless you meant the change |

More about each project: [iOS](../src-tauri/gen/apple/README.md), [Android](../src-tauri/gen/android/README.md). How the
code is laid out: [architecture.md](architecture.md).
