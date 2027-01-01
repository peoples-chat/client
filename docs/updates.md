# The updater of the direct downloads

What the app does to update itself, and how a build gets it. The why, the choices and Brian's answers are in
[updates-plan.md](updates-plan.md); this is card 3 of its section 12 (#379).

## Which builds have it

| Build | Updater | How it updates |
| --- | --- | --- |
| macOS `.dmg`, Windows installer, AppImage | With `--features updater` and `--config src-tauri/tauri.updater.conf.json` | The app, from GitHub Releases |
| Linux `.deb`, `.rpm` | The binary may have it; it stays off (`packageManaged`) | The user (Brian's answer 8) |
| Mac App Store, iOS, Android | Never: no job passes the feature, and the plugin is not a phone's dependency | The store |
| `npm run dev`, `test:rust`, every build today | No | – |

- **The feature `updater`** (`src-tauri/Cargo.toml`) is off by default, so a forgotten flag leaves the updater out. It
  pulls in `tauri-plugin-updater`, which is in the desktop-only dependencies.
- **`src-tauri/tauri.updater.conf.json`** holds `plugins.updater`: the endpoint, the public key,
  `requireSignedVersion` and the Windows install mode. The base `tauri.conf.json` has none of it. A build with the
  feature but without this file is `notInBuild`.
- **The public key is a placeholder until Brian makes the key pair (#511).** While it is:
  - a release build with the feature does not compile (`build.rs`, `src-tauri/src/updates/key.rs`);
  - a debug build with it is `noKey` and asks nothing;
  - `src/release.test.ts` fails if any job of the workflow passes the feature or merges the file.
  
  When the key is there: put it in `tauri.updater.conf.json`, delete the test
  `until_the_key_is_there_a_release_build_with_the_updater_is_refused` and the placeholder half of
  "stays out of every release build", and let card 4 add the feature, the file and `createUpdaterArtifacts` to the
  direct-download jobs.

## What the app does

All of it is in Rust (`core/crates/domain/src/updates/`), driven through our own commands; the page cannot reach the plugin, and
no capability names it.

- **Checks.** At launch, then a day after the last check that got an answer, or a quarter of an hour after one that
  failed (White Noise Android's `AppUpdateRepository`). On by default; `setAutomaticUpdateChecks(false)` stops them
  (Brian's answer 2). "Check now" (`checkForUpdate`) asks at once and waits for a check under way rather than asking
  twice.
- **No check beside a proxy.** While the app has a SOCKS5 proxy (`WN_SOCKS5_PROXY`), or one set wrongly, the updater is
  `proxy` and asks nothing, "Check now" included: "Never silently leak a request outside the configured app proxy"
  (White Noise's desktop app).
- **Downloads only when asked** (`downloadUpdate`), after a check found something. `updateStatusChanged` tells the
  progress about a hundred times. The plugin checks the minisign signature against the built-in key, and with
  `requireSignedVersion` that the signature was made for the version the manifest announces.
- **"Restart now"** (`restartToUpdate`) installs what was downloaded (checking the signature again) and restarts the app
  through the event loop, so the runtime closes as at any exit. On Windows the installer takes over and the plugin ends
  the process itself.

| Phase | Meaning |
| --- | --- |
| `off` + reason | `notInBuild`, `noKey`, `packageManaged`, `proxy` |
| `idle` | Nothing newer, or not asked yet |
| `checking` | |
| `available` | A newer version and its notes; not downloaded |
| `downloading` | Bytes so far, of the total when known |
| `ready` | Downloaded and verified; "Restart now" installs |
| `failed` + stage | `check`, `download` or `install`; a found update can be downloaded again |

The status also has the running version, whether automatic checks are on, and the time of the last check that got an
answer.

## The screens (#381)

In `src/features/updates/`, after White Noise Android's `SettingsAppUpdates.kt`, `AppUpdateUi.kt` and
`AppSelfUpdateDialog.kt`.

The status says what the screens offer (`UpdateStatus::new`): `shown` (About has the section), `rowAction` (the row's
button) and `band`.

- **Settings > Help > About & licenses** has an "Updates" section wherever the updater is not `notInBuild`: the "App
  updates" row says where the updater is (Check for updates, Up to date, a failed check, a version, why it is off) with
  one button (Check now, Update, Show, Restart now), and the switch "Automatically check for updates". A `.deb` or
  `.rpm` has no switch. A phone, the Mac App Store and builds without the feature show nothing.
- **The band** at the top of every screen, under the connectivity band, while there is an update: available (Update
  opens the dialog), downloading (Show), downloaded ("Restart now" installs), or a failed download or install (Retry).
  A failed check is told in About only.
- **The dialog** only opens when the user asks: "Download update?" with the notes, the download's progress (Hide; the
  download cannot be cancelled), "Ready to install" with "Restart now", and "Update failed" with Retry.

## The fake

`src/backend/fake/areas/updates.ts` answers the same commands. A computer has an updater whose checks find nothing at
first; a phone has none (`notInBuild`). In the browser build: `/?update=0.2.0` (the first check finds 0.2.0, or `fail`)
and `/?updater=noKey` (or another reason). Tests use `backend.updates`: `answers`, `failNextDownload`,
`failNextInstall`, `setPhase`.
