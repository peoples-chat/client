# Running the app during development

[mise](https://mise.jdx.dev) installs the tools and runs the tasks. Once in a checkout, `mise trust` (it runs nothing from a
file you have not trusted), `mise install` and `mise run setup`. Then

| With mise | Without | What runs |
| --- | --- | --- |
| `mise run dev` | `npm run dev` | The front end in a browser, with the fake back end, at http://localhost:1420 ([another port](#on-another-port)) |
| `mise run dev:desktop` | `npm run dev:desktop` | The app on this computer |
| `mise run dev:ios` | `npm run dev:ios` | The app in an iOS simulator (Mac only) |
| `mise run dev:android` | `npm run dev:android` | The app on a connected Android phone, or in an emulator |
| `mise run verify` | `npm run verify` | Every check, as agents and CI run them |
| `mise run verify:quick` | `npm run verify:quick` | The same without the browser tests and the production build |
| `mise run test` | `npm test` | The front-end tests |
| `mise run build` | `npm run build` | The type check, and the front end into `dist/` |
| `mise run icons` | `npm run icons` | The launcher icons, from `design/assets/` |
| `mise run setup` | `npm install && scripts/setup.sh` | The packages, and the Odin compiler into `.tools/` |

`mise tasks` lists them. mise is optional: a task only calls the command beside it, after `npm install` when
`package-lock.json` changed, and agents and CI use npm.

The `dev` ones have live reload: a change in `src/` shows at once. Those that run the app also rebuild and restart it when
Rust changes. Stop them with Ctrl-C. They are development builds with the real back end, except `dev`. The simulator and
the emulator stay open. The Vite server of `dev:desktop`, `dev:ios` and `dev:android` ends with them, however they end: so
also with `-- --no-watch`, which ends when the app has started, and when the terminal or program that started them goes away.

`dev:desktop`, `dev:ios` and `dev:android` are `scripts/dev.ts`. It checks the tools below, chooses the device, and starts
Tauri with the environment MDK's build needs (`scripts/with-tools.ts`). A missing tool is one line that says what to
install. Options for Tauri come after `--`, as in `mise run dev:ios "iPhone 17" -- --no-watch`, the same with npm.

## What to install

With mise, `mise install` gets Node (the version of `.node-version`, as in CI) and Java (Temurin 17, as the release builds,
for Android; it sets `JAVA_HOME`). Two tools are not mise's, and `disable_tools` in `mise.toml` keeps them so even when your
own global configuration of mise has them:

- Rust: rustup installs the toolchain in `rust-toolchain.toml` by itself. mise's Rust would set `RUSTUP_TOOLCHAIN`, which
  wins over that file.
- Odin: `scripts/setup.sh` puts the one compiler MDK accepts in `.tools/`, checked against MDK's checksum.

`src/mise.test.ts` fails when a version in `mise.toml` and another file disagree: change them together.

Without mise: [Node](https://nodejs.org) 24 or later, which has npm (CI uses the version in `.node-version`), then `npm install` in the checkout. That is enough for `npm run dev`.

For the app, with and without mise, also [rustup](https://rustup.rs) and Odin, with `mise run setup` or
`scripts/setup.sh`. The first build takes many minutes, the next ones less.

| For | Install |
| --- | --- |
| macOS | Xcode, or its command line tools. Apple silicon only: MDK pins no Odin for Intel Macs |
| Linux, Windows | The packages in [release/desktop.md](release/desktop.md) |
| iOS simulator | Xcode, opened once, with an iOS 18 or later simulator (Settings > Components). `rustup target add aarch64-apple-ios-sim` |
| Android | Android Studio, with platform 37, platform-tools and the NDK named in `src-tauri/gen/android/app/build.gradle.kts` (SDK Manager, "Show package details"). For an emulator: one made in Device Manager. `rustup target add aarch64-linux-android`; for the emulator of an Intel or AMD computer `x86_64-linux-android` |

`ANDROID_HOME`, `NDK_HOME` and `JAVA_HOME` (JDK 17 or later) say where the Android tools are. Unset, the first is Android
Studio's usual folder, the second the project's NDK version in it, and the third, on a Mac, Android Studio's own Java.
mise sets the third.

## Choosing a device

### iOS simulator

```sh
mise run dev:ios                   # the default, below
mise run dev:ios "iPhone 16"       # by name, or by identifier
PC_IOS_SIMULATOR="iPhone 17 Pro" mise run dev:ios
xcrun simctl list devices available
```

The first of these that there is:

1. The one named on the command line.
2. The one in `PC_IOS_SIMULATOR`, a name or an identifier. A name that fits no simulator is an error that lists those there are.
3. An iPhone that is running.
4. An ordinary iPhone, a plain number such as `iPhone 17` or a Pro, with the newest iOS that has one.
5. Any other, such as `iPhone Duo`, Air, Plus, Pro Max, e or SE.

To keep a choice, set the variable in your shell's profile, or in `mise.local.toml` in the checkout, which is yours and not
committed (`mise run` reads it, plain `npm run` does not unless mise is active in your shell):

```toml
[env]
PC_IOS_SIMULATOR = "iPhone 17 Pro"
```

Only simulators with iOS 18 or later count, and never a connected iPhone: Tauri alone would choose that first, so
`scripts/simulator-only/` hides everything but the chosen simulator from it. `xcrun simctl shutdown <identifier>` stops one; the identifier is in the
command's first line.

### Android

```sh
mise run dev:android               # the one connected, else the first emulator
mise run dev:android "Pixel_9"     # by name
adb devices -l
emulator -list-avds
```

With several connected, name one. Tauri looks a name up itself: an emulator's is the one in `emulator -list-avds`, a
phone's is the one it shows over Bluetooth, or else its model.

A phone needs USB debugging: Settings > About phone > tap Build number seven times, then Developer options. The app reaches
the dev server through `adb reverse`, over the cable. The debug build refuses a server at another address (`--host`).

## On another port

The front end's dev server listens on port 1420. Each `dev` command takes `--port`, so that two can run at once, as two
agents or two checkouts do:

```sh
npm run dev -- --port 1430                     # the browser, at http://localhost:1430
npm run dev:desktop -- --port 1431
mise run dev:ios "iPhone 17" -- --port 1432 --no-watch
PC_DEV_PORT=1430 npm run dev:ios               # the same for scripts
```

Which port: `--port`, else `PC_DEV_PORT`, else `PC_TEST_PORT` + 10000 when that is set (the factory gives each worker a
`PC_TEST_PORT` of its own for the browser tests, so a worker's dev server never meets another's: 14967 gives 24967), else
1420. `npm run dev` is `scripts/dev.ts web`, which starts Vite on that port and nothing else; Vite's own options, such as
`--host`, pass through. For the app, `scripts/dev.ts` gives Tauri the address with `--config` (`tauri.conf.json` keeps
1420) and `PC_DEV_PORT` to the `npm run dev` that Tauri starts, so Vite and the app agree. If the port is taken, it says so
before anything starts, and names what holds it: `port 1430 is in use by node (pid 4242) in /path/to/other-checkout`.
`src/dev-command.test.ts` tests it, with two dev servers at once.

That is two checkouts. Within one, Vite allows one dev server whatever the port: a second one ends with `Found another
Vite dev process for this project at http://localhost:1420/ (PID …)`. Use the one that runs.

## In a browser with the real back end

`npm run dev:host` is `npm run dev` with the Rust back end in place of the fake one. It builds the dev host
(`core/crates/devhost`, the back end in a program of its own, without Tauri), starts it on a free port of this computer,
and starts Vite at http://localhost:1420. The page gets a world of its own: a new install, a relay on this computer, and
Ana on that relay to start a chat with. With `?scenario=default` it is Ava's app after a while of use: her account, and
chats with Ana, Ben and Carla (unread, pinned, muted, archived, left, an invitation, a draft). Their apps make all of that
when the world is made, which takes about a quarter of a minute. `?scenario=call-incoming`, `call-answered` and
`call-failed` are the same with a call between her and Ana that begins when the page is there (turn calls on first, in
Developer tools). Nothing leaves the computer: the back end knows that relay alone, and what it
would fetch from the internet (who a Nostr address names, a GIF, a link's preview) fails as without a
network. A relay you name yourself, in the settings or in a remote signer's link, it does contact. Photos and files
you send go to a media server of the world, on this computer. Nobody has a picture there, and a group has none: the back
end takes those only from a public server over HTTPS, so setting one fails (a picture's address that a test's own command
puts into a profile is fetched from where it says). Another tab is another world; loading a page again
is the same one, by the `world=` in its address. The address says which device it is, in the fake's words: a Mac at
first, `?computer=linux` or `windows`, `?phone` or `?phone=android`, and on a phone `&notifications=denied` or
`granted`, and `&pushBuild` for a build with push; on a computer `?update=0.2.0` for a newer version to find, and
`?link=` for the link the app was opened with. Calls connect between the people of a world without a microphone
(`?calls=none` for a build without calls). On a computer the + of a chat gives a picture, a film and a PDF of the world's user without asking, where the app opens
the system's panel; drop or paste a file of your own. On a phone it gives a photo and a film, and above them the newest
of a photo library (`&photos=limited` or `denied`), and a picture's Save to phone puts it there (`&save=denied` or
`failed`): turn on the browser's device toolbar, since the page offers these only with a touch screen. A key you copy
in a world is on a clipboard of that world, not on this computer's: the app says it is copied, and nothing can be pasted.
A file you save goes to a folder of the world's user, which is deleted with the world. A radio is there to pair in
the settings (a mock one; nothing is sent on air). `?previews` turns link previews on; a link to one of the fake's pages
(`https://example.com/recipes/bread`) then has a card. What the dev host does not have yet, it refuses by name. `-- --port` is as for `npm run dev`. It needs what `npm run dev:desktop`
needs to build Rust.

`npm run test:host` runs the browser tests of `tests/host/` against it. `npm run verify` and CI do not run them yet.

Both build the dev host with the profile `host` of `src-tauri/Cargo.toml`, into `src-tauri/target/host/`: its dependencies
are optimized, which the first build pays for once (two and a half minutes and 5 GB on a Mac with 18 cores).

## Without public relays

The app contacts our relays, and an account made in it is published there. A debug build uses one relay on this computer
instead when `PEOPLES_CHAT_RELAY` names it. `--relay` sets it for you, without a variable in front of the command:

```sh
npm run cargo -- run --manifest-path src-tauri/Cargo.toml -p pc-testkit --example relay   # a relay, until Ctrl-C
npm run dev:ios -- --relay ws://127.0.0.1:7777                                     # in another terminal
npm run dev:desktop -- --relay ws://127.0.0.1:7777
mise run dev:ios "iPhone 17" -- --relay ws://127.0.0.1:7777 --no-watch
node scripts/plain-launches.ts <simulator> --relay ws://127.0.0.1:7777             # the installed app, see below
```

The same by hand:

```sh
PEOPLES_CHAT_RELAY=ws://127.0.0.1:7777 mise run dev:desktop
SIMCTL_CHILD_PEOPLES_CHAT_RELAY=ws://127.0.0.1:7777 xcrun simctl launch booted dk.alexandra.peoples.chat
```

`--relay` takes only `ws://` with `localhost` or a loopback address, and says so before anything starts. On iOS it becomes
`SIMCTL_CHILD_PEOPLES_CHAT_RELAY` for Tauri, whose `simctl launch` hands it to the app as `PEOPLES_CHAT_RELAY`; on the
desktop it is `PEOPLES_CHAT_RELAY`. With `--release` it is refused, because a release build ignores it and would use our
relays, and so it is for `dev:android` (below). `src/dev-command.test.ts` tests it.

- It replaces every relay, the ones profiles are looked up on too, and turns off the media and picture servers.
- Only `ws://` or `wss://` with `localhost` or a loopback address. With anything else the app ends with a message, rather
  than go on with the public relays. The log names the relay it uses.
- The data and keys are apart from the usual ones: `development-relay` in the debug build's data folder (below), with the
  keys in it on a computer, and `dk.alexandra.peoples.chat.development` where the keychain is used. An account from one side is never opened with the other side's relays.
- The example relay (the tests' one; another port is its argument) keeps everything in memory. After a restart of it, start
  with a new account.
- The variable has to reach the app's process. On a simulator the `SIMCTL_CHILD_` form does that, for an app that is
  installed. Android starts apps without a variable from outside, so there it does not work.
- A release build does not look at it. `core/crates/marmot/src/runtime/development.rs` has the rule and its tests.

`node scripts/plain-launches.ts <simulator> [times] [seconds] [--relay <address>]` starts the installed app ten times, as a
user does, and says whether it stayed up. It passes the relay of `--relay` on, else `PEOPLES_CHAT_RELAY` of its own
environment, checked the same way, and no other variable. Use an account: without one MDK does much less at launch.

## Where the keys are

| Build | Data folder | Account keys |
| --- | --- | --- |
| Debug, on macOS, Windows and Linux | `dk.alexandra.peoples.chat.debug` (with `PEOPLES_CHAT_RELAY`, its `development-relay`) | Files in `Marmot/development-secrets` in it; keychain service `dk.alexandra.peoples.chat.debug` (with the relay, `dk.alexandra.peoples.chat.development`) |
| Debug, on a phone, a simulator or an emulator | The app's | The platform keychain, `dk.alexandra.peoples.chat` |
| Release | `dk.alexandra.peoples.chat` | The platform keychain, `dk.alexandra.peoples.chat` |

The data folders are side by side: on macOS in `~/Library/Application Support/`, on Linux in `~/.local/share/`, on Windows in
`%APPDATA%\`. A test's folder (`PEOPLES_CHAT_E2E_DATA`) is used as it is.

The app's id is `dk.alexandra.peoples.chat` on every platform, set once in `src-tauri/tauri.conf.json`; the keychain service
is the same (`APP_ID` in `core/crates/marmot/src/runtime/deployment.rs`).

### The id up to 0.1.4

Up to 0.1.4 the computers had the id `chat.peoples.app`, and every build its folder and keychain service named after it
(`chat.peoples.app`, `chat.peoples.app.debug`, `chat.peoples.app.development`). `core/crates/marmot/src/runtime/legacy_id.rs` takes
them over:

- **Data.** At a start, when the build's folder has no data (an empty `Marmot`, or one with MDK's lock file alone) and the
  old folder beside it has, the old `Marmot` folder is moved into the new one, as a whole. Then the old folder has nothing
  left to move, so this happens once; it is removed when nothing else is in it. When the new folder has data, nothing is
  touched. An app of the old id that has its data open is left alone, and its data is taken over at a later start.
- **Keys.** A key only the old keychain service has is read from there, written under the new one, read back, and then
  removed from the old one. Writing or removing a key clears the old service's copy too. macOS may ask once for the login
  password: the old entries belong to the app of the old id.

macOS takes every rebuild for another app and asks for the login password before it may read what an earlier one stored.
So a debug build on a computer does not use the keychain. A debug and a release build on one computer never open each
other's accounts: one keeps the keys in files, the other in the keychain, and before the two were apart a release build
that found a debug build's account failed to start ("Startup failed").

### An account whose key is missing

When a start finds an account whose private key is in no store it reads (a debug build's account in a release build's
folder, a keychain entry that was deleted), it signs that account out and starts the others. Its data stays. The profile
switcher, the choice of a profile and the welcome show it with "Sign in again"; signing in with its key (`nsec`) brings it
back with its chats. A keychain that cannot be read now (locked) signs nobody out: the start waits and fails as before, and
"Startup failed" says why. `core/crates/marmot/src/runtime/host.rs` has the rule.

### Debug accounts made before the folders were apart

Debug builds before this change kept their accounts in the release build's folder. A debug build now starts empty, and a
release build shows those accounts as needing to be signed in again. To keep them for debug builds, quit every copy of the
app and copy the folder (on macOS, once a release build has taken it over from the old id, above):

```sh
cd ~/Library/Application\ Support
mkdir -p dk.alexandra.peoples.chat.debug && cp -Rp dk.alexandra.peoples.chat/Marmot dk.alexandra.peoples.chat.debug/
```

Copy rather than move: release accounts in the same folder stay where the release build looks for them. In the debug copy
they are signed out (their keys are in the release build's keychain entries), and in the release folder the debug accounts
are: remove them there, in Settings, or delete `dk.alexandra.peoples.chat/Marmot/development-secrets`, which holds their keys
in the clear, once the copy works.

- **The files hold the secrets in the clear.** Use development accounts only. On macOS and Linux only your user can read them
  (0600 in a 0700 folder).
- All secrets MDK stores are in them: the account's key, and for an external signer the database key and the session's key.
  The other databases' keys are derived from the account's key. Removing an account removes its files.
- A debug build on a computer looks only in its own folder and under its own keychain service, so it never moves a release
  build's keys into files.
- `PEOPLES_CHAT_KEYCHAIN=1` asks a debug build for the keychain, to test it. New keys then go there; an account whose key is in
  a file keeps using the file. Any other value does nothing. A release build does not look at the variable.
- What an earlier debug build left in the keychain, or a start with the variable, moves into files at the next start without
  it, with one last prompt for each secret. It leaves the keychain only after the file reads back the same. When the prompt is declined or the
  file cannot be written, the key stays where it is, a line beginning with `Keys:` says so, and a later start tries again.
  After the move the keychain is not looked at any more, except for a key that could not be moved.
- `keychain-move.json` beside the files has the account ids of interrupted moves and no secret.

`core/crates/marmot/src/runtime/development.rs` has the choice, `development_secrets.rs` the files and the move.

## Running the Rust tests

```sh
npm run test:rust                                                                  # every one
npm run cargo -- nextest run --manifest-path src-tauri/Cargo.toml chats            # those with "chats" in their name
npm run cargo -- test --manifest-path src-tauri/Cargo.toml chats                   # the same without nextest
```

- Install [cargo-nextest](https://nexte.st): `cargo install --locked cargo-nextest`. `npm run test:rust` then runs every
  test as its own process, many at once, and the doc tests after them, which nextest does not run. Without it, it runs
  the same tests with plain `cargo test`.
- `RUST_TEST_THREADS` is the limit of how many run at once, for both: `scripts/with-tools.ts` hands it to nextest, which
  itself only reads `NEXTEST_TEST_THREADS`. Unset, it is the number of cores.
- `src-tauri/.config/nextest.toml` runs the two-client and launch tests four at a time, and retries nothing.
- With plain `cargo test` the tests with a real runtime take turns (`TURN` in `core/crates/domain/src/identity/accounts/mod.rs` and
  `core/crates/domain/src/api/chats_tests.rs`, `TURNS` in `core/crates/testkit/src/two_clients/mod.rs`). A lock only holds inside one
  process, so with nextest nobody waits. It protects no state that a test depends on: they passed without it, three times.
  It keeps runtimes in one process from holding each other up, which costs more than it gains: 16 at once kept only 1.1
  cores busy, and used 3.5 times the kernel time of nextest. What they wait for in there was not found.
- Wait for an event with a deadline of 60 s, not for a time: other builds run at the same time here. A pause is only for
  what is about time itself, such as a message that expires.

Measured on a Mac with 16 cores that was busy with other work, so the numbers vary: the 525 library tests took 368 s with
turns, 161 to 264 s in one process without turns (266 s with four at once), and 34 s with nextest. The 368 s are from before
the key derivation of `keys_are_exported_raw_and_encrypted` was optimized in `Cargo.toml`, which took a minute of it.

## After a dependency changes

Settings → Help → About & licenses → Open source licenses lists every crate the app links and every npm package its pages
load, with the licence files each ships. The list is `src/features/settings/about/licenses.json`, written by
`npm run licenses` (it reads `cargo metadata` and `node_modules`). Run it after changing `Cargo.toml`, `Cargo.lock`,
`package.json` or `package-lock.json`; `licenses.test.ts` fails when a listed version is no longer locked or a dependency
the app names is missing (a new crate deep down is not noticed: run it anyway). LICENSE and NOTICE.md go
into every bundle through `bundle.resources` in `src-tauri/tauri.conf.json` (`packaging/bundle.test.ts`).

## A real iPhone

Not set up, and `npm run dev:ios` only chooses simulators. It needs, from a person with the Apple account:

1. A developer team, in `APPLE_DEVELOPMENT_TEAM` (its identifier) or chosen in Xcode.
2. The app id `dk.alexandra.peoples.chat` and the App Group `group.dk.alexandra.peoples.chat` registered to that team, or other ones in
   `src-tauri/gen/apple/Config/Shared.xcconfig`. The present ones are placeholders.
3. An Apple Development certificate on this Mac, and the phone in Developer Mode, paired and trusted.
4. `rustup target add aarch64-apple-ios`.

Then `npm run tauri -- ios dev --open` opens the project in Xcode, to run from there. Nothing of this was tried. Don't commit a team
or a profile. Store builds sign differently: [release/README.md](release/README.md).

## Usual failures

| What you see | What to do |
| --- | --- |
| `dev: …` | It says what to do. Nothing was started |
| `port 1420 is in use by …` | Another `npm run dev` runs, maybe in another checkout: the message names it. Tauri would show that one's front end. Stop it, or use [another port](#on-another-port) |
| The app ends with SIGBUS or SIGSEGV at once, on a thread `tokio-rt-worker` | A stack overflow. The app's own threads have the size in `core/crates/marmot/src/executor.rs` ([runtime.md](runtime.md#threads)); a test's have `RUST_MIN_STACK` |
| The Android app ends with SIGSEGV, "stack pointer is not in a rw map", on a thread `pool-N-thread-1` | A stack overflow on the thread wry calls the commands on, whose 1 MiB the app cannot change. A plain `fn` command does too much: make it an `async fn`, which is dispatched on the runtime's threads, and keep its future small ([runtime.md](runtime.md#the-thread-a-command-arrives-on)) |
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
