# Build and release

Proposals for the foreman to install. The first two follow [eddie.chat](https://github.com/eddiechat/client) (MIT).

| File | Goes to |
| --- | --- |
| [.github/workflows/build.yml](../../.github/workflows/build.yml) | installed |
| [.claude/skills/release/SKILL.md](../../.claude/skills/release/SKILL.md) | installed |
| [rust-tests.md](rust-tests.md) | A line of `scripts/verify.sh`, and a step of CI |

`src/release.test.ts` parses the installed workflow and checks the rules below.

## Builds to install by hand

Two commands make a release build with the front end inside the app: no dev server, the public relays of
`core/crates/marmot/src/runtime/deployment.rs` (`PEOPLES_CHAT_RELAY` is ignored), and account secrets in the macOS keychain or the
Android Keystore. They write to `dist-app/` (ignored by git), with the version in the file name, and replace what is there.
`src/build-config.test.ts` checks what they build.

### On this Mac, from a clean checkout

What it needs, once: Xcode, Node (`.node-version`), rustup, and for Android, Android Studio with the SDK, the NDK of
`src-tauri/gen/android/app/build.gradle.kts` (29.0.14206865) and build tools; Rust's targets:

```sh
rustup target add aarch64-apple-darwin aarch64-linux-android
npm install
npm run build:macos     # dist-app/peoples.chat_<version>_aarch64.dmg and .app
npm run build:android   # dist-app/peoples.chat_<version>_arm64.apk and .aab
```

Each also writes a `-symbols` folder (`peoples.chat_<version>_aarch64-symbols`, `peoples.chat_<version>_arm64-symbols`)
with what the stripped app lacks, and checks that it belongs to the app it built: `npm run symbolicate -- <report>
--symbols <folder>` reads a crash report of that app (see [Symbols](#symbols)).

Each installs the Odin compiler into `.tools/` first (`scripts/setup.sh`, which does nothing when it is there). The first
build of each takes a long while: MDK, SQLCipher and OpenSSL are compiled in release mode. The Android build finds the
SDK, NDK and Java as `npm run dev:android` does (`ANDROID_HOME`, `NDK_HOME`, `JAVA_HOME`, or Android Studio's places).

### macOS: `npm run build:macos`

A release build for Apple silicon (arm64), as `.app` and `.dmg`. There is no Apple team, so it is signed ad hoc (`codesign`
identity `-`): macOS knows the app is unchanged, but not who made it. The command checks the signature, the `.dmg`, and
that the app holds no dev server address.

To install: open the `.dmg` and drag `peoples.chat` into Applications. The first time, macOS refuses to open it
("Apple could not verify…"):

1. Open it once from Applications (double-click), and choose **Done** in the warning.
2. Open **System Settings > Privacy & Security**, scroll to Security, and choose **Open Anyway** next to "peoples.chat was
   blocked". Confirm with your password.
3. Open it again and choose **Open Anyway**. Later starts need nothing.

Or, in Terminal, after copying it: `xattr -dr com.apple.quarantine /Applications/peoples.chat.app`.

On first use macOS asks whether the app may use the keychain; allow it ("Always Allow" saves asking on each start). Every new
build is another app to macOS, which asks again.

`src-tauri/Info.macos.plist` (named by `bundle.macOS.infoPlist` in `tauri.conf.json`; a plain `src-tauri/Info.plist`
would be merged into the iOS app too, over its own texts) holds the keys Tauri's bundler does not write, as
`whitenoise-mac/Config/Info.plist` has them:
`NSMicrophoneUsageDescription` (macOS asks for the microphone with that text when a voice message starts, and refuses it
without one) and `ITSAppUsesNonExemptEncryption` (`false`, so App Store Connect asks no export question). The command checks
that the built app's `Contents/Info.plist` has both. iOS has the same encryption key in `src-tauri/gen/apple/project.yml`.
The ad-hoc build keeps Tauri's hardened runtime, under which macOS gives the app the microphone only with the
`com.apple.security.device.audio-input` entitlement, and the camera only with `com.apple.security.device.camera` (video
calls, #998): it signs with `src-tauri/Entitlements.adhoc.plist`, which holds those two entitlements
(`bundle.macOS.entitlements` in `AD_HOC`, `scripts/build.ts`), and the command checks that the signed app has them
(`codesign -d --entitlements - --xml`).
The App Store build signs with `src-tauri/entitlements.plist` (see "The Mac App Store's entitlements" below), which has
`com.apple.security.device.audio-input` besides the sandbox, as
`whitenoise-mac/whitenoise-mac/whitenoise-mac.entitlements` has: a sandboxed app gets no microphone without it.

### Android: `npm run build:android`

A release APK for arm64 phones (every Pixel since the 3, and the Android emulator on an Apple silicon Mac), signed with the
debug key: `~/.android/debug.keystore`, the key Android Studio and Gradle make, made by the command when it is missing.
Gradle builds the unsigned release; the command checks it holds no dev server address, aligns it, signs it (`apksigner`
of the newest build tools) and verifies the signature. The Gradle project signs only when `ANDROID_KEYSTORE_PATH` names a keystore, which only the
release workflow sets (see Google Play below).

There is no universal APK (with 32-bit ARM and x86 too): it would compile the Rust part four times and be about four times
larger, and no device we test needs it. `npm run tauri -- android build --apk` without `--target` builds it, unsigned.

To install, with USB debugging on (Settings > About phone, tap Build number seven times; then Settings > System >
Developer options > USB debugging) and the phone connected:

```sh
adb install -r dist-app/peoples.chat_<version>_arm64.apk
```

The debug key is that of this Mac: an APK from another computer cannot be installed over it (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`)
until the app is removed (`adb uninstall dk.alexandra.peoples.chat`), and removing it removes its accounts.

### No iPhone builds

They need an Apple team to sign with. `npm run dev:ios` runs the app on a simulator.

### Push

Both commands build without push by default. `npm run build:android` builds with it when `PC_PUSH_SERVER_PUBKEY_HEX`
and `PC_PUSH_RELAY_HINT` are set and `src-tauri/gen/android/app/google-services.json` is there, and refuses to build with
only one of them; `npm run build:macos` refuses either. [push.md](../push.md#builds-with-push) has the rules.

A proposal for the workflow, not installed (`.github/` is guarded): once the server exists, variables
`PC_PUSH_SERVER_PUBKEY_HEX` and `PC_PUSH_RELAY_HINT` (not confidential: every app holds them) and a secret
`GOOGLE_SERVICES_JSON`. `build-android` on a tag writes the secret to `src-tauri/gen/android/app/google-services.json` and
adds `--features push` when both variables are set; `build-ios-appstore` adds `--features push` with them in its
environment, and its profile `IOS_MOBILE_PROVISION` must then come from an app id with the push capability. The iOS
project has `aps-environment` in every build, so that holds for its profile even without the feature.

### Windows and Linux

They build on their own system; [desktop.md](desktop.md) says how, with the packages each needs, and
[desktop-builds.yml](desktop-builds.yml) is the CI job that builds and opens them. In short, what a machine or CI job needs:

| | Linux (Ubuntu 22.04 or 24.04, x86_64 or arm64) | Windows 10 or 11 (x86_64) |
| --- | --- | --- |
| Node | The version in `.node-version`, with npm | The same |
| Rust | rustup; `rust-toolchain.toml` picks the version | rustup, with Visual Studio's C++ build tools (MSVC) |
| Shell | bash | Git Bash: `scripts/*.sh` are bash |
| System packages | `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libdbus-1-dev clang file xdg-utils` (and `xvfb xauth libarchive-tools` for the smoke open) | Strawberry Perl, named in `OPENSSL_SRC_PERL`; WebView2 (in Windows 11; the installer fetches it) |
| Odin | `scripts/setup.sh` | `scripts/setup.sh` |
| Build | `npm ci && APPIMAGE_EXTRACT_AND_RUN=1 npm run tauri -- build --config '{"build":{"devUrl":null}}'` | `npm ci && npm run tauri -- build --config '{"build":{"devUrl":null}}'` |
| Makes | `.deb`, `.rpm`, `.AppImage` in `src-tauri/target/release/bundle/` | `-setup.exe`, in `src-tauri/target/release/bundle/nsis/` |
| Keys | A Secret Service (GNOME Keyring, KWallet, KeePassXC) when the app runs | The system's credential store, nothing to install |

The `--config` removes the dev server's address, which Tauri would otherwise build into the app with the rest of
`tauri.conf.json`; every release build in [build.yml](../../.github/workflows/build.yml) has it. Unsigned: SmartScreen warns on Windows. The `build-desktop` job of [build.yml](../../.github/workflows/build.yml) runs the same on GitHub's runners.

## Symbols

Release builds ship without symbol tables, and keep them outside the app so that crash reports can be read (#1098). The
release profile of `src-tauri/Cargo.toml` builds with function names and lines (`debug = "line-tables-only"`) and strips
(`strip = "symbols"`); where the symbols go depends on the platform:

| Build | Stripped by | Symbols | Given to the store |
| --- | --- | --- | --- |
| macOS (`.app`, `.dmg`, Mac App Store `.pkg`) | cargo, after rustc made the `.dSYM` (`split-debuginfo = "packed"`: cargo's default on macOS, `unpacked`, makes none) | `peoples-chat.dSYM` | No: a `.pkg` cannot carry them. Xcode's Organizer reads App Store crashes with the `.dSYM` from the artifact |
| iOS (IPA) | Xcode, when it archives | the archive's `.dSYM`s (Xcode's `dwarf-with-dsym` for Release; the Rust library brings its line tables) | Yes: the export puts them in the IPA's `Symbols/`, which TestFlight takes; the workflow checks it |
| Android (APK, AAB) | Gradle (cargo is told `CARGO_PROFILE_RELEASE_STRIP=none` and `CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO=off` by `gen/android/buildSrc/.../BuildTask.kt`) | cargo's unstripped `libpeoples_chat_lib.so` | Yes: `debugSymbolLevel = "SYMBOL_TABLE"` puts the symbol table in the AAB's `BUNDLE-METADATA` for Google Play |
| Linux (`.deb`, `.AppImage`) | `scripts/symbols.ts split`, Tauri's `beforeBundleCommand`, with `objcopy` (cargo builds with `STRIP=none` and `SPLIT_DEBUGINFO=off`) | `peoples-chat.debug` (the binary links to it by `.gnu_debuglink`) | no store |
| Windows | nothing to strip: MSVC never puts symbols in the `.exe` (cargo is told not to strip, or MSVC writes no `.pdb`) | `*.pdb` | no store |

Every build job uploads them as an artifact `symbols-<version>-<build>`, where `<build>` is the Rust target, or
`macos-appstore` (kept 90 days, GitHub's longest by default). The stable release job also attaches each one to the GitHub
release as `symbols-<version>-<build>.zip`, so the symbols of a release are kept as long as the release (Brian,
2026-12-08). Android keeps them for release builds (tags); the debug APK of other runs is not stripped.

To read a crash report (a macOS or iOS `.ips`, from Console, the device's Analytics Data or Xcode's Organizer, or an
Android tombstone or the `DEBUG` lines of `adb logcat`):

```sh
npm run symbolicate -- crash.ips --version 0.1.9               # the release's symbols zip, else the run's artifact (gh; GH_REPO=owner/repo outside a clone)
npm run symbolicate -- tombstone_03 --symbols dist-app/peoples.chat_0.1.8_arm64-symbols   # a local build's
```

It looks up the frames of the app's own binary (`peoples-chat` on macOS, `peoples.chat` on iOS,
`libpeoples_chat_lib.so` on Android) and prints every thread, the crashed one first, with function, file and line. It
looks in the release's `symbols-*.zip` first, then picks the artifact whose binary has the report's UUID or build id,
newest first, so a report of any run of that version works. macOS frames are named with `atos`, Android's with the NDK's `llvm-symbolizer`. Windows and Linux have no crash
report format of their own here: their symbol files are kept for a debugger.

## The version

`package.json` has the version. `npm run version -- X.Y.Z` writes it there and to `package-lock.json`,
`src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and the iOS project (`src-tauri/gen/apple/project.yml` and its
`Info.plist`); `npm run version` prints it, and fails when a copy differs;
`npm run version -- --check vX.Y.Z` is what CI runs on a tag. Three plain numbers only.
`npm run version -- --release-only BASE` prints `true` when every change since `BASE` is the version as
`npm run version` writes it, the release notes or a root document; Verify's `scope` job then runs only the type checks
and unit tests.

## Jobs

| Job | Runs on | What it does |
| --- | --- | --- |
| `config` | every run | Checks the tag; says which secrets exist (true or false), and whether it is a cache run (then all false) |
| `build-desktop` | every run | macOS (arm64, x64), Linux, Windows; unsigned. A cache run uploads nothing |
| `build-macos-appstore` | tag or by hand, with its secrets; every cache run | Signed `.pkg`; uploaded when publishing. A cache run compiles it unsigned and stops |
| `build-ios-appstore` | tag or by hand, with its secrets; every cache run | Signed IPA; to TestFlight when publishing. A cache run archives it unsigned (`--no-sign --archive-only`) and stops |
| `build-ios-simulator` | by hand only, not on a cache run | Unsigned simulator app. No release needs it, and `release-stable` does not wait for it |
| `build-android` | every run | Branch and by hand: debug APK. Tag: release APK and AAB, signed with the upload key when its secrets are set, else unsigned. Cache run: the tag's release build without the key or its passwords, nothing uploaded. May fail without failing the run, as in the reference |
| `upload-play` | tag, when publishing, with its secrets; never a cache run | The signed AAB to a Google Play testing track |
| `release-stable` | tag, when publishing; never a cache run | GitHub release |

## The Rust cache

Since #514 (Brian approved the change of `build.yml` on 2026-12-11; installed by #516).

A release asks for four or five macOS runners at once, each compiling the Rust part from scratch for about 1.5 hours,
and GitHub often has none free (0.1.11 lost three jobs to "not acquired by Runner"). A tag run can restore only caches
of its own tag or of `main`, and `main` no longer builds. So:

- **No simulator app on tags.** `build-ios-simulator` runs only by hand (`workflow_dispatch`, not `cache_only`). That is
  one macOS runner fewer per release.
- **Cache runs on main, by hand.** A run by hand on `main` with the input `cache_only` ("Run workflow", tick it) is a
  cache run. The foreman starts one after a dependency update (MDK, Tauri, the toolchain). A plain run by hand is still
  a full build with uploads, and a version tag still a release. Pushes to main start nothing (Brian, 2026-12-12): at
  first a push that changed `src-tauri/Cargo.lock` started a cache run, but every release commit changes it, so the
  cache run took the scarce macOS runners from the release it was meant to speed up.
- A cache run runs the jobs that compile Rust in a release (`build-desktop` with its whole matrix,
  `build-macos-appstore`, `build-ios-appstore`, `build-android`) as far as their build, with the same job IDs, targets,
  profile and `swatinem/rust-cache` inputs as a tag run, so it saves under the keys a tag run looks up. The App Store
  jobs and Android compile unsigned. It signs, notarizes, uploads and publishes nothing, keeps no artifacts, and never
  reaches the App Store, TestFlight, Google Play or a GitHub release: `config` sets every secret's output to false on
  a cache run, and each such step and job also checks `cache` itself. `src/release.test.ts` runs the conditions of
  every step for a tag, a plain run by hand and three kinds of cache run, and checks that a tag's release runs every step
  of its jobs apart from the cache run's builds and the Android debug APK (and no simulator app).
- **Saved on main, not on tags.** A cache saved by a tag run can only be restored by that tag, so the caches set
  `save-if` to skip saving on a tag. A tag run restores main's newest cache of the job; when the Cargo.lock differs,
  rust-cache falls back to its key without the lock file's hash, and cargo rebuilds only what changed.
- **Only the Apple jobs save** (Brian, 2026-12-11). The first cache run measured about 2 GB per cache (Linux 2.04 GB,
  Windows 1.87 GB), well above the estimates below, so one set of all seven would not fit GitHub's 10 GB and the caches
  would push each other out. The macOS legs of `build-desktop`, `build-macos-appstore` and `build-ios-appstore` save:
  macOS runners are scarce and slow, and their caches are what shortens a release. Linux, Windows and Android restore
  whatever is there but never save (`save-if` false), as their runners are plentiful. A cache run still compiles them.

To check that it works: run the workflow by hand on `main` with `cache_only`, then the next tag run's "Rust cache"
steps should report "Cache restored from key" (not "No cache found").

### Sizes

GitHub keeps at most 10 GB of caches per repository and removes the least recently used beyond that, and any cache not
used for 7 days. Not measured here (no runner): estimates from what each job compiles, as rust-cache stores it (the
target folder's release dependencies without our own crate, plus cargo's registry and git checkouts, zstd-compressed).
The dependencies are the same everywhere (Tauri, MDK and OpenMLS, SQLCipher with its OpenSSL, LiveKit's libwebrtc
bindings; the prebuilt libwebrtc itself is outside `target/` and not cached), with line tables (`debug =
"line-tables-only"`):

| Cache | Job, key | Estimate |
| --- | --- | --- |
| macOS arm64 | `build-desktop`, `aarch64-apple-darwin` | 0.6–1 GB |
| macOS x64 | `build-desktop`, `x86_64-apple-darwin` | 0.6–1 GB |
| Linux | `build-desktop`, `x86_64-unknown-linux-gnu` | 0.6–1 GB |
| Windows | `build-desktop`, `x86_64-pc-windows-msvc` | 0.8–1.5 GB (MSVC's `.pdb`s) |
| Mac App Store | `build-macos-appstore` | 0.6–1 GB |
| iOS | `build-ios-appstore` | 0.6–1 GB |
| Android | `build-android` | 0.6–1 GB |
| **One set** | | **about 4.5–7.5 GB** |

One set fits. The risks:

1. When Cargo.lock changes, a new set is saved beside the old one until GitHub evicts the old (least recently used, so
   the right one goes first); for a while the repository is over 10 GB.
2. `verify-noise.yml` saves a debug cache on every pull request (1–2 GB each, scoped to that pull request): a few busy
   pull requests push main's caches out, as main's are used only when a tag is built. If tag runs report no cache, give
   that rust-cache `save-if: false`, or let it save only one shared key.
3. With no release and no cache run for 7 days, main's caches expire. Run the workflow with `cache_only` before
   tagging, or add a weekly `schedule` that runs it (not done: it costs four macOS runners a week).
4. `build-desktop`'s arm64 leg and `build-macos-appstore` compile the same target twice, but with another minimum macOS
   (12.0 for the store), so C code differs; sharing a key would make them overwrite each other. Kept apart.

Before #514, every tag run also saved a cache per job, which no later run could restore: as much again per release.

## Secrets and variables

None is set by this proposal. Certificates, profiles and the API key are base64.

| Secret | Jobs | What it is |
| --- | --- | --- |
| `APPLE_DIST_CERT_P12_BASE64`, `APPLE_DIST_CERT_PASSWORD` | `build-macos-appstore`, `build-ios-appstore` | Apple Distribution certificate (.p12) |
| `APPLE_INSTALLER_CERT_P12_BASE64`, `APPLE_INSTALLER_CERT_PASSWORD` | `build-macos-appstore` | Mac Installer Distribution certificate (.p12) |
| `APPLE_MACOS_PROFILE_BASE64` | `build-macos-appstore` | Mac App Store profile of `dk.alexandra.peoples.chat` |
| `APPLE_IOS_PROFILE_BASE64` | `build-ios-appstore` | iOS App Store profile of `dk.alexandra.peoples.chat` |
| `APPLE_ASC_KEY_ID`, `APPLE_ASC_ISSUER_ID`, `APPLE_ASC_KEY_P8_BASE64` | `build-macos-appstore`, `build-ios-appstore` (upload steps only) | App Store Connect API key (.p8) |
| `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` | `build-android` (tag only) | Google Play upload key (.jks, base64), its passwords and alias |
| `PLAY_SERVICE_ACCOUNT_JSON` | `upload-play` | Google Cloud service account key (JSON, plain text) with release access to the app in the Play Console |

`config` also looks at each of them, only for whether it is empty. The release jobs use GitHub's own job token.

| Variable | Jobs | What it is |
| --- | --- | --- |
| `PUBLISH_RELEASES` | `config`, and through it `release-stable` and the upload steps | `true` turns publishing on. Anything else, or unset, is off |
| `APPLE_TEAM_ID` | `build-ios-appstore` (and `config`, for both store jobs) | Team ID. Not confidential: every signed app shows it |
| `APPLE_SIGNING_IDENTITY` | `build-macos-appstore` | Name of the distribution certificate |
| `APPLE_INSTALLER_IDENTITY` | `build-macos-appstore` | Name of the installer certificate |
| `PLAY_TRACK` | `upload-play` | Play track: `internal` when unset; `alpha`, `beta` or `production` |
| `PLAY_RELEASE_STATUS` | `upload-play` | `completed` when unset on the `internal` track, so testers get each build at once; `draft` when unset on the other tracks. Set it to `draft` to roll out by hand in the Play Console, or to `completed` for another track (#378) |

A store job is skipped, not failed, when one of its secrets or variables is missing. `build-macos-appstore` is also skipped
while there is no `src-tauri/entitlements.plist`.

### The Mac App Store's entitlements

`src-tauri/entitlements.plist`, approved by Brian on 2026-12-04. It starts from White Noise's Mac entitlements:

| Entitlement | Why |
| --- | --- |
| `com.apple.security.app-sandbox` | Required for the Mac App Store |
| `com.apple.security.network.client` | Relays, media servers, link previews; MeshCore radios over TCP |
| `com.apple.security.device.audio-input` | Voice messages (`NSMicrophoneUsageDescription` is in `Info.macos.plist`) |
| `com.apple.security.files.user-selected.read-write`, `files.downloads.read-write`, `files.bookmarks.app-scope` | Sending and saving attachments, importing the profile key from a file |
| `com.apple.security.device.serial` | Not in White Noise: MeshCore radios over USB serial (`/dev/cu.usbmodem*`) |
| `com.apple.security.device.bluetooth` | Not in White Noise: MeshCore radios over Bluetooth (#1045; `NSBluetoothAlwaysUsageDescription` is in `Info.macos.plist`) |
| `com.apple.security.device.camera` | Not in White Noise: the camera of a video call (#998; `NSCameraUsageDescription` is in `Info.macos.plist`). A computer still never scans a code |

Left out on purpose: location (sharing a
location only opens a maps app), push (`aps-environment`; push is not built yet) and keychain access groups (the app uses
only its own keychain items, which a sandboxed app may).

To check on the first App Store build, as the sandbox may stop them:
1. Start at login (`tauri-plugin-autostart`) writes a LaunchAgent, which a sandboxed app may not; it may need Apple's
   login-item API (`SMAppService`) or to be hidden in the App Store build.
2. Single instance and deep links: a second launch, or a clicked link, should still reach the running app.
3. The data lives in the app's container (`~/Library/Containers/…`), so an App Store copy starts without the data of a
   downloaded copy: expected for a separate install.

Secrets reach the steps as environment variables and are decoded into `$RUNNER_TEMP` only, and removed at the end. Two
things leave it by design: the provisioning profile is inside the signed app (Apple requires that, and the `.pkg` and IPA
are uploaded as artifacts), and Xcode finds the iOS profile through a link in `~/Library/MobileDevice` to the file in
`$RUNNER_TEMP`.

## Actions

Pinned to the commits MDK's own CI uses (`.github/workflows/ci.yml` in marmot-protocol/mdk): `actions/checkout` v6,
`actions/upload-artifact` v7, `actions/download-artifact` v8, `swatinem/rust-cache` v2. Google Play: `r0adkll/upload-google-play`
v1.1.5, pinned to its release commit. The reference's other actions are
replaced by what the runner has or by a script, because no commit for them could be verified here:

| Reference | Here |
| --- | --- |
| dtolnay/rust-toolchain@nightly | `rustup toolchain install`, with `rust-toolchain.toml` (stable) |
| Its JavaScript runtime and package manager, latest | `scripts/install-node.sh`: the Node of `.node-version`, with npm, from nodejs.org, checksum-verified |
| tauri-apps/tauri-action | `npm run tauri -- build` |
| actions/setup-java, android-actions/setup-android | The runner's Temurin 17 and Android SDK |
| softprops/action-gh-release | `gh release` |

## Other differences from the reference

Compared step by step with the reference's `build.yml`. What is not listed is the same, apart from names, wording and shell
quoting.

### Whole workflow

- Triggers: `main`, as in the reference (`noise-migration` until it was merged into `main` on 2026-12-04).
- `defaults: run: shell: bash`, so every step is bash with `-eo pipefail`, also on Windows. The reference leaves the
  runner's default (PowerShell on Windows) and sets bash for one step.
- The run's token can only read (`permissions: contents: read`), except in the two release jobs. Checkouts keep no
  credentials.
- New jobs: `config`, because a job's `if` cannot read secrets, and `build-ios-simulator`, so that a simulator app can be
  built (by hand only). Every other job needs `config`.
- Cache runs on `main` (#514, [The Rust cache](#the-rust-cache)); the reference
  builds everything on every push to its main branch.
- Publishing: `PUBLISH_RELEASES` gates the GitHub releases, `altool` and the TestFlight notes. In the reference the release
  jobs have no condition, so a push to the main branch tries both.
- A tag must equal the version in the repository (`npm run version -- --check`, in `config`). The reference rewrites
  `tauri.conf.json` from the tag in each build job; here the tagged commit is what is built.
- Removed: the ONNX Runtime steps (`download-ort.sh`, the Android `jniLibs` copy, the `ORT_*` variables) and
  delete-older-releases.
- Odin: every build job runs `scripts/setup.sh`, which now covers Windows (version and checksum from MDK's
  `scripts/install-odin.sh`). `.gitattributes` keeps the shell scripts' line endings on Windows.
- `npm ci`; `npm run tauri`, which sets MDK's build environment, instead of `npx tauri`; `--ci` on
  the mobile commands.
- The action versions: checkout v6 (reference v4), upload-artifact v7 (v4), download-artifact v8 (v4); see Actions.
- Secrets are decoded into `$RUNNER_TEMP`, with `umask 077` (not the macOS profile, which is copied into the app and must be
  readable there). The reference sets no umask, and also uses `/tmp`, `~/private_keys`, `~/Library` and the working copy.
- The steps print no signing settings, identities, profile names or project files: the reference's listings
  (`find-identity`, `project.yml`, `codesign -d`, `ls`) are gone, and `set-key-partition-list` writes to `/dev/null`.

### `build-desktop`

- macOS x64 is added to the matrix, built on the arm64 runner: MDK pins no Odin compiler for x64 Macs.
- `npm run tauri -- build --no-sign`, with `CI=true`, instead of tauri-action; no GitHub token in the build's environment.
- Windows: the build sets `OPENSSL_SRC_PERL` to the runner's Strawberry Perl. SQLCipher's OpenSSL runs plain `perl`
  otherwise, which in Git Bash is Git's own, and OpenSSL's `Configurations/windows-checker.pm` refuses that one because its
  paths have forward slashes. The reference builds through tauri-action, not in bash. macOS and Linux keep their own Perl.
- More Linux packages: `libdbus-1-dev`, `clang`, `xdg-utils` (the first two also in `build-android`).
- rust-cache has a `key` per target, because two legs of the matrix share an operating system.
- Artifacts: the patterns `.app`, `.nsis.zip` and the second one for `nsis/*.exe` are gone (a folder, a file this build does
  not make, and a repetition).

### `build-macos-appstore`

- Runs only when its secrets, variables and `src-tauri/entitlements.plist` exist. The reference has no such condition and
  reads `entitlements.plist` from the repository's root.
- Order: the app is built, unsigned, before any certificate is imported, and then copied to `$RUNNER_TEMP` and signed there.
  The reference imports first, lets Tauri sign, and signs again.
- `APPLE_TEAM_ID` and `APPLE_SIGNING_IDENTITY` are variables; in the reference they are secrets. This job does not use the
  team ID itself (`config` does). The installer certificate's name is the variable `APPLE_INSTALLER_IDENTITY`; in the
  reference it is text in the workflow with the team ID in it.
- Keychain: `security list-keychains -d user -s` instead of `default-keychain -s`, so that it is searched without becoming
  the default; `set-keychain-settings -lut 7200` instead of `-t 7200 -u`, so it also locks on sleep, and before the unlock
  instead of after it. The file is `$RUNNER_TEMP/build.keychain-db`, not `/tmp/build.keychain`.
- The provisioning profile is decoded in `$RUNNER_TEMP`, not in `src-tauri/`, and has no step of its own.
- Signing: libraries and frameworks first, innermost first, then the bundle with its main binary, in one `codesign`. The
  reference signs the main binary first, and ignores an error in a library.
- The `.pkg` is made in `$RUNNER_TEMP`. It is uploaded as an artifact before validation and store upload (the reference does
  it after them), so that it is kept when Apple refuses it, with `if-no-files-found: error` (reference: the default, `warn`).
- The API key is in `$RUNNER_TEMP/private_keys`, which `altool` finds through `API_PRIVATE_KEYS_DIR`, and is removed at the
  end. The reference uses `~/private_keys` and leaves it.
- The clean-up step also removes the API key, the profile and the app's copy.

### `build-ios-appstore`

- Runs only when its secrets and variables exist.
- Order: the project is generated, and its icons fixed, before the certificate is imported. The reference does it after.
  `npm run icons` puts our icons in the generated project.
- Certificate import: `-T /usr/bin/codesign` instead of `-A`, so that only `codesign` may use the key and not every program.
  `set-key-partition-list` has `-s` (signing keys only).
- Profile: Xcode's folder gets a link to the file in `$RUNNER_TEMP`, not a copy, and the profile's plist goes through a file
  instead of standard input.
- `APPLE_TEAM_ID` is a variable; in the reference it is a secret.
- Signing settings: `scripts/ios-signing.ts` replaces the inline Ruby. They go in the target only, not also in
  `settingGroups`: the target's own settings win. Like the reference it then runs `xcodegen` and writes
  `ExportOptions.plist`.
- `libapp.a`: the reference's three fixes (`buildPhase: none`, removing old `Externals`, deleting the file from the IPA) are
  gone. Tauri's project no longer bundles it, and changing an IPA after signing breaks its signature. The job fails if the
  file is there.
- Build environment: `APPLE_DEVELOPMENT_TEAM` replaces `APPLE_TEAM_ID` (it is the name Tauri reads), and the API key is not
  in it.
- Finding the IPA is a step of its own. The IPA is uploaded as an artifact before validation and store upload (the reference
  does it after them), as the one file found, with `if-no-files-found: error` (reference: `**/*.ipa`, `warn`).
- The API key: as in `build-macos-appstore`.
- TestFlight notes: `scripts/testflight-notes.ts` replaces the inline Python and its unpinned packages. It looks for the
  iOS build of this version instead of the newest one, changes the `en-US` text instead of the first, and its token has
  `iat`.
- The clean-up step also removes the certificate, the profile, the link to it and the API key.

### `build-android`

- Pushes, and runs by hand, build an installable debug APK; the reference builds an unsigned release on every run, which
  cannot be installed. Tags build the unsigned release, as in the reference.
- Java, the NDK and `NDK_HOME` are set up in one step, from `$ANDROID_HOME` instead of `$ANDROID_SDK_ROOT`.
- `scripts/with-tools.ts` sets `RANLIB_*`, as OpenSSL's build needs.
- The project is the committed one: the reference deletes and generates it, which would lose our manifest.

### Google Play (`upload-play`, not in the reference)

Added 2026-12-04 at Brian's request. Play signs the app with its own app key (Play App Signing); we sign with an upload key.

1. Make the upload key once, on a trusted computer, and keep it and its passwords outside the repository:
   `keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000`.
2. Set the four secrets `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS` and `KEY_PASSWORD` (the names Brian gave them on 2026-12-04; the build passes them to Gradle as `ANDROID_KEYSTORE_PATH` and the other `ANDROID_*` variables) (`base64 -i upload.jks | pbcopy` for the keystore). From then on a tag builds a
   signed AAB and APK.
3. The first bundle of a new app must be uploaded by hand in the Play Console (Testing > Internal testing): download
   `android-build` from the tag's run and upload its `.aab`. Play's API takes uploads only after that.
4. For automatic uploads: a Google Cloud service account with a JSON key, invited in the Play Console (Users and
   permissions) with release rights for the app; its JSON is `PLAY_SERVICE_ACCOUNT_JSON`.

Each version gets its own `versionCode` from the version number (Tauri: major × 1,000,000 + minor × 1,000 + patch), so
every release needs a new version, as Play refuses a code twice.

**Testers get each build at once** (#378, card 2 of
[the updates plan](../updates-plan.md#12-implementation-cards-in-order); Brian's answer 7 of 11 December 2026). With
`PLAY_RELEASE_STATUS` unset, an upload to the internal track goes out as `completed`: internal testers can install it as
soon as Play has processed it, and Play updates their installs from then on, with no rollout by hand in the Play Console.
Uploads to `alpha`, `beta` or `production` stay drafts unless the variable says `completed`, so a public track never goes
out by accident. No Play in-app updates (the same answer): Play updates the app.

- **If Play answers "Only releases with status draft may be created on draft app"**, the app has never been rolled out on
  any track. Roll out one internal-testing release by hand in the Play Console once, or set `PLAY_RELEASE_STATUS` to
  `draft` until then *(to check on the first tag built with this workflow)*.
- **To stop automatic rollout** without a workflow change, set the variable `PLAY_RELEASE_STATUS` to `draft`.

### `release-stable`

- No checkout: they need nothing from the repository. The short commit is the first seven characters of `GITHUB_SHA` instead
  of `git rev-parse --short`, and it, the date and the version are made in the release step.
- `gh release` instead of action-gh-release: an existing release gets the files again (`--clobber`), its text stays.
- Store artifacts are downloaded only when their job succeeded, instead of with `continue-on-error`, so a failed download
  fails the release. The Android download keeps `continue-on-error`, as that job may fail.
- The file patterns `.app.tar.gz` and `.nsis.zip` are gone; this build makes neither.
- There is no `release-dev` and no build on a push to `main` (Brian, 2026-12-11): the workflow runs for a version tag or by hand only, and Verify runs on the pull request only.
- `release-stable` runs only on a tag (reference: every run), also waits for `build-android`, and runs when a store job was
  skipped, but not when one failed. It requires the tag to exist (`--verify-tag`). Its text names only the store uploads
  that happened.
- The signed APK is attached as `peoples.chat-android-arm64.apk` (Gradle names it `app-universal-release.apk`). The name is the
  same on every release, so the website can link `releases/latest/download/peoples.chat-android-arm64.apk` (Brian,
  2026-12-14). The App Bundle keeps Gradle's name.

### Release skill

- `npm run version` instead of hand edits; it also changes `package-lock.json` and `Cargo.lock`. `npm run verify` runs before the commit.
- A release branch, merged by a person, instead of a push to `main`; the tag goes on the merged commit, after
  `npm run version -- --check`. Pushed tags are never moved and nothing is forced.
- A separate question before the push and before the tag. The second says what the tag starts, and whether it publishes.
- The version is given without `v`. The first release is the version in `package.json`, not always `v0.1.0`.
- `CHANGELOG.md` is made when it is missing, and the entry goes above the newest one instead of after line 6.

## End-to-end tests

`npm run test:e2e` runs two apps against a relay on the runner ([e2e.md](../e2e.md)). It is not part of `npm run verify`.
Each app is a dev host, which is the core in a program of its own: the run builds the dev host, the relay and the front
end, and no app. A proposal for CI, not installed (`.github/` is guarded): a job of its own, beside the others, so that a
slow or failed run holds up no build.

```yaml
e2e:
  runs-on: ubuntu-24.04 # with the packages the `rust` job of verify-noise.yml installs
  timeout-minutes: 45
  steps:
    - uses: actions/checkout@v6 # pinned as the other jobs
    - run: scripts/install-node.sh
    - run: npm ci && scripts/setup.sh
    - uses: swatinem/rust-cache@v2 # pinned as the other jobs
      with: { workspaces: src-tauri }
    - run: npm run test:e2e
    - if: failure()
      uses: actions/upload-artifact@v7 # pinned as the other jobs
      with: { name: e2e, path: .factory/e2e }
```

- No display is needed: a dev host has no window, and the front end is in Playwright's own Chromium.
- `.factory/e2e/` has each test's logs (the relay, each app, each page's console) and what each page showed when one
  fails.
- Nightly or on `main` only is enough at first.
- This job was never run: it is written from the `rust` job and from what the run needs on a Mac.
- Until 2026-12-30 the scenarios drove the whole app through a bridge that only a debug build with a feature of its
  own had. That is gone from the code. `packaging/smoke.ts`, which the Linux and Windows builds of
  [desktop-builds.yml](desktop-builds.yml) run, still fails a package whose program reads the bridge's variable, and
  one that has the dev host in it.

## What was run

On this Mac (Apple silicon, 2026-12-01). Unless a row says "with npm", it ran before #904, when
another package manager started the same scripts.

| Command | Result |
| --- | --- |
| `npm run build` | Passed, in `npm run verify` (with npm) and in each build below |
| `npm run tauri -- build --target aarch64-apple-darwin --bundles app,dmg --no-sign` | Passed, again with the runtime of #202: `.app` 57.94 MiB, `.dmg` 23.51 MiB |
| `npm run tauri -- ios init --ci` | Passed |
| `npm run icons` | Passed, with npm. `icon.icns` gets other bytes |
| `npm run tauri -- ios build --debug --target aarch64-sim --ci` | Passed, with npm, also in Xcode's build phase |
| `npm run tauri -- ios build --ci --no-sign --target aarch64-sim` | Passed, again with the runtime of #202: `peoples.chat.app` |
| `npm run tauri -- android init --ci` | Passed, with NDK 29.0.14206865 |
| `npm run tauri -- android build --ci --debug --apk --target aarch64` | Passed, with JDK 21: `app-universal-debug.apk`. The first try failed in OpenSSL (`aarch64-linux-android-ranlib: command not found`); `scripts/with-tools.ts` now names the NDK's `llvm-ranlib`. Run before #203, #206 and #202 were merged; not repeated since (the command was refused in the sandbox) |
| `scripts/setup.sh` | Passed (macOS branch) |
| `npm run version`, and `-- --check` with a right and a wrong tag | Passed, and refused the wrong one; with npm |
| `npm run build:macos` (#921, 2026-12-02, from a checkout without `src-tauri/target` or `.tools`) | Passed in 31 minutes, then about 10 for a rebuild of the app alone: `.app` 79.58 MiB, `.dmg` 29.46 MiB; ad-hoc signature and `.dmg` verified, no dev server address in the binary. Two failures on the way, fixed in the script: Finder's AppleScript for the `.dmg` window timed out (now `CI=true`), and Tauri keeps `tauri.conf.json`, dev address included, in the binary (now removed with a patch) |
| `npm run build:android` (#921, 2026-12-02, after an interrupted first try) | Passed in about 20 minutes: `peoples.chat_0.1.0_arm64.apk`, 87 MiB, and the `.idsig` of its v4 signature next to it (for `adb install --incremental`); no dev server address in the library; signed with the debug key (`CN=Android Debug`), `apksigner verify` passed |

Not run:

| Command | Reason |
| --- | --- |
| The workflow itself, actionlint | No GitHub here, and actionlint is not installed (also for #514). The test parses the YAML, runs `bash -n` on every step, and evaluates every `if` for tag, by-hand and cache runs |
| `rustup toolchain install`, `rustup target add`, `xcodegen`, `brew install imagemagick`, `magick`, `ditto` | Not allowed in the factory's sandbox |
| `scripts/install-node.sh` | Same; the checksums are nodejs.org's published ones, and the test runs it with stand-ins for the programs it calls |
| `npm run tauri -- build --target x86_64-apple-darwin --no-sign` | Tried: the Rust target is not installed here, and `rustup` is not allowed. That the x64 app compiles with the arm64 Odin is unproven |
| The Linux and Windows builds, the Windows branches of the scripts | No such machine here. The test runs the `Build Tauri app` step as on Windows in this Mac's bash, with a stand-in for npm; that OpenSSL then builds is unproven |
| `npm run tauri -- android build --ci --target aarch64` (release) | Runs on tags only, on Linux |
| Signing, `altool`, TestFlight notes against Apple, `gh release` | Need secrets or GitHub. The notes script is tested against a fake server, the signing edit on the generated project |
