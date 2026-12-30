# Keeping the app up to date: strategy and decisions (#1097)

How each channel we ship gets a new version to its users today, what the app could add, what that needs, and what Brian
must decide before go-live. This document is research and a plan only. Nothing here is built, keyed or published.

**In short**

- **iOS, Android and the Mac App Store already update themselves.** The stores install new versions in the background.
  The app adds nothing there, apart from an optional "a newer version exists" or "this version is too old" notice.
  Self-updating is forbidden in the Mac App Store build.
- **The direct downloads update nothing today.** That covers the macOS `.dmg`, the Windows installer, the AppImage, the
  `.deb` and the `.rpm`. Tauri's updater plugin can update the `.dmg` app, the Windows installer and the AppImage
  (`.deb` and `.rpm` with an admin password), from a signed `latest.json` on GitHub Releases.
- **Signing comes first on macOS.** The direct macOS download is built unsigned, which is why 0.1.5 opened as "damaged".
  Every unsigned or ad-hoc build is also a new app to the keychain. An updater on top of that would make every update ask
  for keychain access again. Developer ID signing and notarization come before the updater.
- **The minimum version can travel over Nostr.** Old apps can learn it without a new outside service: a signed
  release-announcement event on the relays the app already uses. White Noise Android finds its updates the same way,
  from signed Zapstore events on a relay. MLS itself already stops an old app from joining a group whose required
  features it lacks.
- **Every check tells a server something.** The server sees the IP, the time and that this person uses peoples.chat.
  Whether GitHub counts as an outside service, and whether desktop checks are on by default, are Brian's questions 1
  and 2 ([section 11](#11-questions-for-brian)).

## Sources

Read from the factory's reference checkouts (`~/factory/repos/marmot-protocol/`), at these commits. A source below is written
`repo: path:line` and is at `https://github.com/marmot-protocol/<repo>/blob/<commit>/<path>`.

| Short name | Repository | Commit | Committed |
| --- | --- | --- | --- |
| `android` | `whitenoise-android` | `431af93cb39610d0f299cbf2be68cfd63f1a0844` | 2026-11-28 |
| `linux` | `whitenoise-linux` (the desktop app: Linux, Windows, macOS) | `341e2248c6f7cb123e135689b8b41debc37fcf4c` | 2026-11-30 |
| `ios` | `whitenoise-ios` | `1b9c8b8c971692c01eed16d4200e011f632714b3` | 2026-11-26 |
| `mac` | `whitenoise-mac` | `11666c4674c04cf70b8203db9824cea1035a8bbe` | 2026-11-28 |
| `marmot` | `marmot` (the spec) | `03f0cff211d8941fec9fb1c800d9703a3034c81d` | 2026-11-30 |
| `ours` | this repository | `83331f982020a23534bdd80b510b6793ddbb88ea` | 2026-12-08 |

`android: U/…` stands for `app/src/main/java/dev/ipf/whitenoise/android/updates/…`. Tauri facts come from the Tauri CLI
2.13.0 in `node_modules/@tauri-apps/cli/` (`CHANGELOG.md`, `config.schema.json`), which this repository installs. This run
had no web access, and there are no checkouts of Signal, Element, Apple's, Google's or Tauri's documentation. Statements
from memory of those are marked *(to check)*. Conclusions that no file states are marked *(inferred)*.

## 1. Where we are today

From `ours: .github/workflows/build.yml` and `ours: docs/release/`:

| Channel | Built by | Signed | Reaches users through |
| --- | --- | --- | --- |
| iOS | `build-ios-appstore` (`:344`) | Apple distribution | TestFlight upload when publishing (`:473-498`) |
| Android | `build-android` (`:574`), `upload-play` (`:659`) | Upload key; Play re-signs | Play track `PLAY_TRACK`, default `internal`, status `PLAY_RELEASE_STATUS`, default **`draft`** (`:688-689`) |
| Mac App Store | `build-macos-appstore` (`:181`) | Apple distribution + installer | App Store Connect (`:322-333`) |
| macOS direct | `build-desktop` (`:83`) | **Unsigned** (`--no-sign`, `:161`) | `.dmg` on GitHub Releases (`:822-826`) |
| Windows | `build-desktop` | **Unsigned** | NSIS `.exe`, per-user install (`ours: src-tauri/tauri.windows.conf.json`) |
| Linux | `build-desktop` | **Unsigned** | `.AppImage`, `.deb`, `.rpm` (`ours: src-tauri/tauri.linux.conf.json`) |

- Nothing in the app checks for updates. `ours: docs/release/desktop.md:76` lists "Updates: None | The updater task".
- `ours: src-tauri/Cargo.toml` has no `tauri-plugin-updater`, and `ours: src-tauri/tauri.conf.json` has no
  `plugins.updater` and no `bundle.createUpdaterArtifacts`. Tauri's schema default for that is `false`
  (`config.schema.json:93`).
- The releases are made with `gh release` (`build.yml:747-749`, `:824-826`), not with `tauri-action`. Any `latest.json`
  would be written by our own step.
- **Why Android testers wait.** Each Play upload is a draft until someone rolls it out by hand in the Play Console
  (`PLAY_RELEASE_STATUS` default `draft`). Play's own update schedule only starts after that *(inferred)*.

## 2. iOS: TestFlight and the App Store

**The store's part.**
- **App Store.** iOS installs app updates in the background when "App Updates" is on, which is the default *(to check)*.
  A release can use phased release: automatic updates go out over 7 days (1, 2, 5, 10, 20, 50, 100 %). Anyone can still
  update by hand from the App Store at once *(to check)*.
- **TestFlight.** An internal tester sees a build minutes after Apple has processed it. External testers need a beta
  review for the first build of a version *(to check)*. The TestFlight app updates the app by itself when its
  "Automatic Updates" is on. Every TestFlight build expires 90 days after upload *(to check)*, which is a built-in
  maximum age for testers.

**The app's part.**
- **Self-updating is impossible on iOS** (no installing code; App Review Guideline 2.5.2 *(to check)*). The app may only
  say that a newer version exists and link to the App Store.
- **What it would query, option A: Apple's lookup API.** `https://itunes.apple.com/lookup?bundleId=dk.alexandra.peoples.chat`
  returns the store's current `version` *(to check)*. It tells Apple the IP and the bundle id, which Apple knows from the
  install anyway. It knows nothing about TestFlight builds, and it lags behind a release by hours *(to check)*.
- **Option B: our signed release event** ([section 8.4](#84-how-an-old-app-learns-it-without-an-outside-service)). It is
  read from relays the app already talks to, so no new server sees the user. It covers TestFlight too.
- **White Noise iOS and macOS** have no update check: `sources.txt` names no update, Sparkle, appcast or lookup file in
  `ios` or `mac`, and `mac: Config/Info.plist` has no `SUFeedURL`. This run could not search inside their files.

**Prerequisites.** None beyond the existing Apple team and the TestFlight upload.

## 3. Android: Google Play

**The store's part.**
- **Play updates installed apps in the background** under the user's "Auto-update apps" setting. Updates may wait for
  Wi-Fi and charging, and Play delays an update while the app is in the foreground *(to check)*. Most users have a new
  version within a day or two. A staged rollout (a percentage) slows that on purpose *(to check)*.
- **Testing tracks.** On the internal track a build is available to testers minutes after it is rolled out, with no
  review. Closed and open testing go through review *(to check)*. Our builds wait as drafts (section 1).

**The app's part: Play in-app updates.**
- **What it is.** Google's Play Core library `com.google.android.play:app-update` asks the Play Store app whether a newer
  version is on the user's track. It then runs one of two flows *(to check)*:
  - **flexible:** downloads in the background while the app is used, then asks to restart;
  - **immediate:** a full-screen Play page that blocks the app until it is updated.
- **Priority and staleness.** A release can carry an update priority from 0 to 5, set only through the Play Developer
  API (`inAppUpdatePriority`), not in the console. Together with "days since Play learned of the update", it picks
  flexible or immediate *(to check)*. It works only for installs from Play.
- **Privacy.** It talks only to the Play Store app on the phone, which is already Google's *(inferred)*.
- **It needs native code.** A Kotlin Tauri plugin.
- **It is a closed-source Google library** (Play Core SDK terms) in an AGPL app *(to check)*.
- **White Noise does not use it.** Its `play` flavor sets `SELF_UPDATE_ENABLED` to `false` and "routes updates to the
  listing" (`android: app/build.gradle.kts:675-685`). `app-update` is not among its dependencies
  (`android: gradle/libs.versions.toml`, `app/build.gradle.kts`). Its Play flow is a no-op: "Play distribution builds
  never resolve, download, verify, or install APKs in-app" (`android: app/src/play/…/updates/PlayAppSelfUpdateFlow.kt:6`).
  The update worker is not scheduled on Play (`android: U/AppUpdateWorker.kt:71`, `U/AppUpdateRepository.kt:68`).
- **White Noise's own self-updater, for reference** (`zapstore` flavor, outside Play). Its checks:
  - It reads kind-30063 release events from `wss://relay.zapstore.dev`, signed by a pinned publisher key
    (`android: U/ZapstoreReleaseClient.kt:16`, `:49-54`, `:82-86`, `:122`).
  - It checks at most every 24 hours, 15 minutes after a failure, and not on Data Saver (`U/AppUpdateRepository.kt:38-49`,
    `:146-147`; `U/AppUpdateAdmission.kt`).
  - Before installing, it verifies the APK's SHA-256 and its signer (`app/src/zapstore/…/updates/AppSelfUpdateDownloader.kt`,
    `AppSelfUpdateInstaller.kt:34-52`).
  - Its banner cannot be dismissed once you are three or more releases behind (`U/AppUpdateModels.kt`).
  - Play forbids this kind of self-update in Play builds, so it is not an option for our Play build *(to check:
    Play's Device and Network Abuse policy)*.

**Prerequisites.** The Play account and upload key Brian holds. A switch from `draft` to `completed` on the internal
track, so testers get each build without a manual rollout.

## 4. macOS

### 4.1 The Mac App Store

**The store's part.** The App Store installs updates automatically when "Automatic Updates" is on in its settings *(to
check)*. Phased release works as on iOS. TestFlight for Mac works as on iOS.

**The app's part.** At most a "newer version exists" notice, as on iOS.

**Self-updating is forbidden.** App Review Guideline 2.4.5 (vii): Mac App Store apps must take their updates from the Mac
App Store and may not use other update mechanisms *(to check: exact wording)*. The sandbox
(`ours: src-tauri/entitlements.plist`) would not let the app replace itself anyway *(inferred)*. So the updater must not
be in that build at all, not merely switched off. How:

1. **A Cargo feature that is off by default.** Add `updater = ["dep:tauri-plugin-updater"]`, with the dependency in the
   desktop-only section (`[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]`, where
   `tauri-plugin-dialog` already is). Leave it out of `default`. Only the direct-download jobs pass `--features updater`.
   The plugin registration and the update code sit behind `#[cfg(feature = "updater")]`. A forgotten flag then gives a
   build without an updater, never an App Store build with one. The Windows job already passes `--no-default-features`
   (`build.yml:158`), so a default-on feature would be lost there anyway.
2. **The plugin's configuration in a separate file.** Put `plugins.updater` and `bundle.createUpdaterArtifacts` in
   `src-tauri/tauri.updater.conf.json`, which only the direct-download jobs merge with `--config`. The base
   `tauri.conf.json` stays without them.
3. **No front-end permission.** Drive the updater from Rust through our own commands and events, as the back end does
   everywhere (`CLAUDE.md`, Architecture). Then no capability file names `updater:*`, and no capability differs between
   builds *(inferred)*.
4. **Tests.** A test in `src/release.test.ts` that `build-macos-appstore` passes no `updater` feature and no updater
   config. A check in that job that the built binary does not contain the plugin, for example
   `cargo tree -e features --features …` with no `tauri-plugin-updater` in it.

### 4.2 The direct `.dmg` from GitHub Releases

**The store's part.** None. macOS does not update apps from outside the App Store.

**The app's part.** Tauri's updater (section 6). On macOS it downloads `peoples.chat.app.tar.gz` and its `.sig`, checks
the signature, and replaces the `.app` in place. The next start runs the new version *(to check)*.

**Prerequisites.**
- **Developer ID signing and notarization.** The CI build is `--no-sign` (`build.yml:161`).
  - An unsigned arm64 app downloaded from the web is refused by Gatekeeper as "damaged" *(inferred: matches 0.1.5)*.
    The local `npm run build:macos` signs ad hoc and gets the milder "could not verify" warning
    (`ours: docs/release/README.md:39-51`).
  - With a Developer ID Application certificate, `notarytool` and `stapler`, the download opens normally *(to check)*.
  - The certificate comes with the Apple Developer Program membership we already have for the App Store builds
    *(to check)*.
- **It matters for updates too.** "Every new build is another app to macOS, which asks again" for the keychain
  (`ours: docs/release/README.md:53-54`). Under Developer ID, the keychain trusts the team and bundle id, so a signed
  update keeps access without asking *(inferred)*. White Noise ships its macOS desktop build ad hoc and says a Developer
  ID "need[s] an Apple Developer account" (`linux: docs/install.md:81`).

## 5. Windows and Linux

### 5.1 Windows: the installer from GitHub Releases

**The store's part.** None. We are not in the Microsoft Store.

**The app's part.** Tauri's updater on Windows downloads the signed NSIS installer and its `.sig`. It runs the installer
in `passive` mode (a progress bar, no questions), and the app quits for it *(to check)*. Our NSIS installs per user
(`installMode: currentUser`), so an update needs no administrator prompt *(inferred)*. White Noise's desktop build uses
Velopack on Windows. It checks GitHub releases at launch and every six hours, downloads in the background, and shows
"Restart now" (`linux: app/updater.odin:1-32`, `linux: docs/install.md:59`).

**Prerequisites: Windows code signing.**
- **Unsigned today.** SmartScreen warns on every unsigned download (`ours: docs/release/desktop.md:75`).
  - A file the updater downloads carries no "mark of the web", so updates themselves would not trip SmartScreen
    *(inferred)*.
  - First installs and Defender reputation still need a signature.
- **The options** *(to check, prices from memory)*:
  - **Microsoft's cloud signing** (Trusted Signing, later Artifact Signing): about 10 USD a month. Only organisations with
    some years of verifiable history, or individuals in some countries, are eligible.
  - **An OV code-signing certificate:** about 200–500 USD a year, on a hardware token or a cloud HSM.
  - **EV certificates** no longer get SmartScreen reputation at once, so they no longer earn their price.

### 5.2 Linux: AppImage

**The store's part.** None. AppImages are not managed by the system.

**The app's part.** Tauri's updater replaces the AppImage file in place (`$APPIMAGE`). The user must be able to write to
that file *(to check)*.
- **White Noise's AppImage** uses AppImageUpdate: signed delta updates that keep the previous image for rollback.
- **White Noise's checks are off by default.** Settings > About has "Check now", and "Automatically download updates"
  checks at launch and every six hours. "Automatic downloads are off until you enable them"
  (`linux: docs/install.md:60`, `:73`; `linux: app/updater.odin:191-193`, `:372-380`).

**Prerequisites.** The updater's own signature is enough. A GPG signature for people who check by hand is optional.

### 5.3 Linux: `.deb` (and `.rpm`, which we also build)

**The store's part.** None while we have no package repository. With an APT (and RPM) repository, the system's own
updater would install new versions with the rest of the system. That repository is something to host and sign, which
makes it an outside service under the 2026-12-02 scope (`ours: docs/scope.md`).

**The app's part.**
- **Tauri's updater can update a `.deb`.** It signs `.deb` updater artifacts (CLI changelog, `#11562`). It installs the
  package with an administrator password prompt *(to check: also `.rpm`)*.
- **It knows which package it came from.** Since Tauri 2.12 the bundler patches the binary with the bundle type it was
  packed as, "required when shipping multiple bundle types per platform that should each update with their own
  installer format" (CLI changelog 2.12.0, `af465eae1`). So the AppImage takes the AppImage update and the `.deb` takes
  the `.deb` update.
- **White Noise ships no `.deb`.** Its tarballs and development builds do not update themselves
  (`linux: docs/install.md:63`).

## 6. Tauri's updater plugin, `tauri-plugin-updater`

*(Mostly from memory of the plugin's v2 documentation: to check. The CLI facts are quoted from the local 2.13.0 changelog.)*

- **Keys.** `tauri signer generate` makes a minisign key pair.
  - The public key goes into the app's configuration (`plugins.updater.pubkey`).
  - The private key and its password sign each release in CI, as the environment variables `TAURI_SIGNING_PRIVATE_KEY`
    (or `TAURI_SIGNING_PRIVATE_KEY_PATH`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (CLI changelog, `:321-323`).
  - Since 2.12 the signature's trusted comment also records the app version, and the plugin's `requireSignedVersion`
    refuses a manifest that pairs a version with another release's file (CLI changelog 2.12.0, `f45ec0dcf`). We should
    turn it on.
- **Artifacts.** With `bundle.createUpdaterArtifacts: true`, `tauri build` writes, beside each bundle, the file the
  updater installs and its `.sig`:
  - macOS: `.app.tar.gz`;
  - Windows: the NSIS `.exe` itself;
  - Linux: the `.AppImage` and the `.deb`.
  
  The `v1Compatible` value makes the old zipped form, which we don't need (`config.schema.json:2686-2710`).
- **Endpoints.** `plugins.updater.endpoints` is a list of HTTPS URLs, tried in order. A URL may contain `{{target}}`,
  `{{arch}}` and `{{current_version}}`. A static file needs none of them.
- **`latest.json`.** A static manifest:

  ```json
  {
    "version": "0.2.0",
    "notes": "…",
    "pub_date": "2026-12-20T12:00:00Z",
    "platforms": {
      "darwin-aarch64": { "url": "https://github.com/…/peoples.chat.app.tar.gz", "signature": "<contents of .sig>" },
      "windows-x86_64": { "url": "…/peoples.chat_0.2.0_x64-setup.exe", "signature": "…" },
      "linux-x86_64-appimage": { "url": "…/peoples.chat_0.2.0_amd64.AppImage", "signature": "…" },
      "linux-x86_64-deb": { "url": "…/peoples.chat_0.2.0_amd64.deb", "signature": "…" }
    }
  }
  ```

  - **`tauri-action` writes it for you.** It builds this file from the `.sig` files and uploads it to the release
    (`includeUpdaterJson`).
  - **We need our own step.** Our workflow uses `gh release`, so a small script in `release-stable` must write it.
  - **The endpoint.** `https://github.com/<owner>/<repo>/releases/latest/download/latest.json` always serves the newest
    non-prerelease release. Development builds (`dev-<sha>`, prereleases) are then never offered.
- **What the app does.**
  - `check()` fetches the manifest and compares versions (semver).
  - `download_and_install()` fetches the file, verifies the signature against the built-in public key, and installs.
  - The app then restarts. On Windows it quits for the installer.
  - All of this can be driven from Rust. The manifest's raw JSON is available to the app, so extra fields (such as a
    minimum version) can ride along.
- **Mobile.** The plugin supports desktop only, so mobile builds leave it out anyway.
- **Losing the private key** means no update can be signed for the apps in the field. Every desktop user would have to
  download a new build by hand. Rotating the key works through a last update, signed with the old key, that carries the
  new public key.

## 7. Privacy

**What a check reveals.**
- **To the server:** the IP address, the time, and that this IP runs peoples.chat; with a version in the URL, also the
  version. The TLS connection and User-Agent may say more *(to check: the plugin's User-Agent)*.
- **When the user updates:** a download of a specific file.
- **On GitHub's side:** GitHub (Microsoft) sees all of this for GitHub endpoints.
- **To relays:** a relay read for the Nostr release event (8.4) tells the relay nothing new, because the app is already
  connected to it *(inferred)*.

**Can it be switched off?** Yes, for everything the app does itself. The updater runs only when our code calls
`check()`, and the store notices only when we query. The store's own updating is the user's setting in the store.

**What others do.**

| App | Update checks | Can the user switch them off? | Source |
| --- | --- | --- | --- |
| White Noise Android (Play) | None in the app; Play does it | (store setting) | `android: app/build.gradle.kts:682-685`, `U/AppUpdateWorker.kt:71` |
| White Noise Android (Zapstore) | Signed Nostr events from `relay.zapstore.dev`, at most every 24 h, not on Data Saver | No setting found; "Check now" in Settings | `android: U/ZapstoreReleaseClient.kt`, `U/AppUpdateRepository.kt`, `ui/settings/SettingsAppUpdates.kt` |
| White Noise desktop, AppImage | AppImageUpdate | **Off until the user enables it** | `linux: docs/install.md:60` |
| White Noise desktop, macOS | Sparkle | Sparkle asks before checking automatically; a preference | `linux: docs/install.md:61-62` |
| White Noise desktop, Windows | Velopack, GitHub releases, launch and every 6 h | No setting found | `linux: docs/install.md:59`, `app/updater.odin:30-32` |
| White Noise desktop, any | Checks are off while a SOCKS5 proxy is set: "Never silently leak a request outside the configured app proxy" | (automatic) | `linux: docs/install.md:65-66`, `app/appimage_update_client.c:309-310` |
| Signal Desktop | Checks Signal's update server regularly; Linux uses Signal's APT repository | No switch that I know of *(to check)* | memory *(to check)* |
| Signal Android, website APK | Its own updater, Signal's `latest.json`; Play builds use Play | *(to check)* | memory *(to check)* |
| Signal, all | Builds expire after about 90 days, and Signal's server refuses clients that are too old | No | memory *(to check)* |
| Element Desktop | Electron's auto-updater on Windows and macOS against Element's package server; APT repository on Linux. Operators can unset the update URL in the config | No switch for the user that I know of *(to check)* | memory *(to check)* |

## 8. Old versions that can no longer talk to new ones

### 8.1 Marmot and MLS groups: the protocol already gates features

Marmot gates by capability, not by app version:

> Before creating a group or adding a member, clients check that the target KeyPackages support the capabilities required
> by the group. A group MUST NOT be created with features that the initial members cannot process.
> (`marmot: protocol-core/group-setup.md:24-25`)

> The resulting epoch is valid only if every current member LeafNode advertises every extension type, proposal type, and
> credential type named by `required_capabilities` […] A Commit therefore cannot make a capability required while
> retaining a member that does not advertise it. (`:109-111`)

What this means for an old app *(inferred)*:
- It cannot be added to a group that needs a feature it lacks; the inviter sees that the invite failed.
- A group cannot start requiring a feature while an old member is still in it.
- An old app is never silently broken inside a group.
- It does fall out of the features: it cannot be invited to new groups that need them.

That is a reason to ask people to update, not a reason to shut old apps out.

### 8.2 New message kinds and call signalling

- **New message kinds.** An old app shows a new inner kind as an "Unsupported" card (`ours: docs/presence-protocol.md:8`,
  `:41-48`).
- **Call signals.** They are kind 10 messages inside the chat (`ours: docs/calls.md:225-227`). An old app that does not
  understand a newer signal misses the call or fails it, and the caller sees no answer *(inferred)*.
- **Future protocol changes.** The call protocol has no version field to say "too old" with. A version (or capability)
  in the offer would let the callee answer "update to take this call". That belongs with the next change to the call
  protocol, not here.

### 8.3 Should there be a minimum supported version?

**Recommended: yes, as a published number, with a warning rather than a lock.**
- **Why publish it.** It lets us retire a bug (a security fix, a broken MLS state machine) and tell people why their chats
  misbehave.
- **Why warn and not lock.** A hard lock in a messenger cuts people off from their chats with no way back but an update.
  On mobile that update may be days away in the store queue.
- **What Signal does.** It locks: builds expire, and its server refuses old clients *(to check)*. We have no server that
  could refuse anything. The relays carry every client's events.

### 8.4 How an old app learns it without an outside service

| Way | Outside service? | Covers | Notes |
| --- | --- | --- | --- |
| **Signed Nostr release event** on `wss://relay.peoples.chat`, ours and in every account's relay list (`ours: core/crates/marmot/src/runtime/deployment.rs:10-29`) | No new one: the app is already connected | Every channel, TestFlight included | A replaceable event signed by a release key Brian holds, carrying the latest version per channel, the minimum supported version, and a notes URL. The public key is built into the app; any event not signed by it is ignored. This is White Noise Android's pattern with Zapstore (section 3). Not on White Noise's relays: they "accept only the event kinds White Noise needs" (`deployment.rs:20-21`) |
| `minimum_version` in `latest.json` on GitHub Releases | Yes, GitHub *(see question 1)* | Direct desktop downloads only | Free if we adopt the updater anyway |
| Apple's lookup API | Yes, Apple; it already knows about the install | App Store only | Latest version only, no minimum |
| Build expiry (Signal's way) | No network at all | Every channel | Hard and blunt; TestFlight has it already (90 days) |

**Does a GitHub Releases check count as an outside service?** It is run by a third party that sees the user's IP and
that they use peoples.chat. On those terms it is one, as Apple's and Google's push services are in
`ours: docs/push-plan.md`. It is also already where the desktop downloads come from, and a check at a static URL sends no
version or account. This is Brian's question 1.

## 9. Keys and accounts

Brian holds every key and account; the factory only reads secret names in CI.

| What | For | Who holds it | Cost *(to check)* | If lost |
| --- | --- | --- | --- | --- |
| Tauri updater key (minisign) and its password | Signing desktop updates | Brian: offline copy, plus a GitHub secret `TAURI_SIGNING_PRIVATE_KEY` / `_PASSWORD` | Free | Desktop users reinstall by hand once |
| Release-announcement Nostr key | Signing the release event (8.4) | Brian, kept apart from his personal key | Free | Ship a new public key in an update; old apps stop hearing announcements |
| Apple Developer ID Application certificate, notarization (App Store Connect API key, which CI already has) | Signing and notarizing the `.dmg` | Brian's Apple team | Included in the Apple Developer Program, 99 USD a year, already paid for the App Store builds | Revoke and reissue; old downloads keep working |
| Windows code signing | First installs without SmartScreen warnings | Brian or his organisation | About 10 USD a month (Microsoft's cloud signing, if eligible), or about 200–500 USD a year (OV certificate) | Reissue; reputation starts over |
| Google Play account and upload key | Play | Brian (exists) | 25 USD once | Upload key can be reset through Google |
| Apple distribution certificate, profiles | App Store, TestFlight | Brian (exists) | (above) | Reissue |
| Optional: GPG key for an APT/RPM repository, and its hosting | `.deb`/`.rpm` updates by the system | Brian | Free key; hosting is an outside service | Users re-add the repository |

## 10. Recommended strategy

1. **Let the stores do it.** iOS (App Store, TestFlight), Android (Play) and the Mac App Store take no self-updater, and
   no Play in-app updates, as White Noise does. On Play, roll internal-track builds out at once (`completed`) instead of
   leaving drafts.
2. **Sign the direct downloads first.**
   - macOS: Developer ID and notarization. Without them the download is "damaged" and every update would ask for the
     keychain again.
   - Windows: code signing, if Brian buys it (question 4). Updates work without it, but first installs warn.
3. **Then Tauri's updater for the `.dmg`, Windows installer, AppImage and `.deb`.**
   - **Build.** Behind an off-by-default `updater` Cargo feature that only the direct-download jobs enable, so it can
     never reach the Mac App Store build.
   - **Manifest.** A static `latest.json` on the latest GitHub release, with `requireSignedVersion` on.
   - **Checks.** At launch and then once a day, as White Noise Android does (24 h; its desktop app checks every 6 h).
     Downloads happen only after the user agrees, and a "Restart now" button installs. Settings > About gets
     "Check now" and an "Automatically check for updates" switch.
   - **Proxy.** No check while a proxy is set that the updater cannot use (White Noise's rule).
4. **Publish the minimum supported version as a signed Nostr release event** on our relays, read by every build. It
   warns, and does not lock: a banner that cannot be dismissed once the app is below the minimum or three releases
   behind, as White Noise Android's banner. On store builds it links to the store; on direct builds it starts the
   updater.
5. **Say it in the privacy text.** What an update check reveals, and to whom.

## 11. Questions for Brian

1. **Is GitHub Releases acceptable as the desktop update source?** GitHub would see the IP and that the user runs
   peoples.chat, but no version. If not, where should `latest.json` and the files live: `peoples.chat`'s own server, or
   the website?
2. **Desktop update checks: on by default (with a switch), ask on first start (as Sparkle does), or off until the user
   turns them on (as White Noise's AppImage)?**
3. **Will you create the updater signing key** (`npx tauri signer generate`), keep an offline copy, and add it as the
   secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`? Losing it means every desktop user
   reinstalls by hand once.
4. **Windows signing: Microsoft's cloud signing (about 10 USD a month, if your organisation is eligible), an OV
   certificate (about 200–500 USD a year), or unsigned with SmartScreen warnings for now?**
5. **Will you create a Developer ID Application certificate** under the existing Apple team, and add it with its password
   as secrets, so the `.dmg` is signed and notarized?
6. **Minimum version:**
   - Do you accept a signed release-announcement event on our relays, with a separate key you hold, as the way apps learn
     the latest and minimum versions?
   - Should being below the minimum only warn (recommended) or also block sending?
7. **Google Play:**
   - May internal-track releases go out as `completed` (set the variable `PLAY_RELEASE_STATUS`), so testers get them
     without a manual rollout?
   - Do you agree to no Play in-app updates (a closed-source Google library, and native code)?
8. **Linux `.deb` and `.rpm`:**
   - Should they update through the app (an administrator password at each update)?
   - Or leave them to the user, with the notice only?
   - Or wait for an APT/RPM repository later, which is an outside service?

### Answers (Brian, 11 December 2026)

1. Yes: GitHub Releases is the desktop update source.
2. On by default, with a switch in Settings to turn automatic checks off.
3. Brian creates the updater signing key, keeps an offline copy and adds the two secrets (card #511).
4. Unsigned for now: Windows shows the SmartScreen warning. Signing can come later; card 6 is not planned for now.
5. Brian creates a Developer ID Application certificate under the existing Apple team and adds it as secrets (card #512).
6. Yes to a signed release announcement on our relays, with a separate key Brian holds (card #511). Below the minimum
   version only warns; sending is never blocked.
7. Yes: internal-track releases go out as `completed`. No Play in-app updates.
8. Linux `.deb` and `.rpm` get the notice only; the user updates them. No updater path and no package repository.

## 12. Implementation cards, in order

| # | Card | Size | Needs |
| --- | --- | --- | --- |
| 1 | **macOS direct download signed and notarized.** Developer ID signing, `notarytool submit --wait`, `stapler staple` in `build-desktop`; `src/release.test.ts` checks the steps; a smoke check with `spctl -a -vv`. Workflow change is a proposal for the foreman, as in `docs/release/`. | M | Q5 |
| 2 | **Play testers get builds at once.** Internal track `completed`; document `PLAY_RELEASE_STATUS`; test in `src/release.test.ts`. | S | Q7 |
| 3 | **Updater in the app, desktop only.** `tauri-plugin-updater` behind an off-by-default `updater` feature; `tauri.updater.conf.json` with endpoint, public key, `requireSignedVersion`; Rust commands and events (`check`, `download`, `restart`, progress); fake back end with the same interface; test that the Mac App Store job and mobile builds don't have it. | M | Q1, Q3 |
| 4 | **Release pipeline writes `latest.json`.** `createUpdaterArtifacts` in the direct jobs, signing with the secrets, a script that builds `latest.json` from the `.sig` files and uploads it to the stable release; tests on the script. | S | Card 3, Q3 |
| 5 | **Update screens.** Settings > About: version, "Check now", automatic-check switch; the update dialog and "Restart now" banner. White Noise Android's texts and rules (`ui/updates/AppUpdateUi.kt`, `ui/AppSelfUpdateDialog.kt`, `ui/settings/SettingsAppUpdates.kt`), the design's layout; both widths, light and dark. | M | Card 3, Q2 |
| 6 | **Windows installer signed.** Sign the NSIS installer (and the app binary) in `build-desktop`. | S | Q4 |
| 7 | **Signed release event: publishing.** A release step that signs and publishes the announcement (latest per channel, minimum, notes URL) to our relays, with the release key from a secret; event format written down in `docs/`. | S | Q6 |
| 8 | **Signed release event: reading.** Every build reads it from the relays it already uses, checks the signature against the built-in key, and shows "newer version" / "below the minimum" (store link on store builds, the updater on direct builds). | M | Card 7, card 5 |
| 9 | **Privacy text.** What update checks and the release event reveal, in the app's privacy screen and `docs/`. | S | Cards 3, 8 |
| 10 | **Linux packages.** Whatever Q8 decides: the `.deb`/`.rpm` updater path with its password prompt, or the notice only. | S | Q8, card 4 |
