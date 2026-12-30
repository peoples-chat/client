# Phone

What only the phone's system can do for the app: authenticate its owner, cover the app, say whether the camera may be used,
and keep a copied secret on the clipboard for a while only. Around it: the app lock, screen privacy, the QR scanner, and links
that open the app.

| Where | What it holds |
| --- | --- |
| `plugins/phone/src/lib.rs` | `Phone`: what the back end calls. On a desktop system everything answers `Unsupported` |
| `src-tauri/src/desktop/owner.rs` | A computer's prompt for the lock instead: Touch ID or the password, Windows Hello; none on Linux (see [desktop](../../docs/desktop.md)) |
| `plugins/phone/ios`, `plugins/phone/android` | The native sides. The page cannot call them |
| `src-tauri/src/plugins/phone.rs` | What starts it, the opened link that waits for the page, and the system as the core asks it: a phone's through the plugin, a computer's through its own |
| `core/crates/domain/src/api/phone.rs` | The commands |
| `core/crates/domain/src/ports/platform.rs` | What the commands ask of the system (`OwnerAuth`, `Platform`), and the types the page sends and gets |
| `core/crates/domain/src/session/lock.rs`, `api/lock.rs` | The app lock: its rules, and what a page asks of it. It hears of the scene from the system, asks for the owner, and tells the system what to keep from sight |
| `src/features/lock/appLock.ts`, `LockScreen.tsx`, `PrivacyPage.tsx` | The page's copy of the lock, its screen and its settings |
| `src/features/lock/links.ts`, `OpenedLinks.tsx` | What links mean, and opening them |
| `src/features/lock/scanner/` | The scanner |

`?phone` or `?phone=android` in the address of the browser build makes the fake a phone.

## The lock

- The page locks: it knows when the app was left and for how long, and hides everything else (`html[data-shield]` in
  `lock.css`), also what opens meanwhile. The preferences are in the device's storage. It never touches the runtime.
- The system covers: a window (iOS) or a view (Android) over the app from the moment it is not in use until the page has drawn
  what it may show after the return and said so (`releaseCover`). Each time away has a number, so a late release does not
  uncover the next one.
- Times are the native side's: the page can hear of a phase long after it happened.
- A launch is locked. A phone without a passcode opens, as its owner could never be proven; one that does not answer does not.
- Turning the lock off and a longer grace period need the owner; a shorter one does not.
- The prompt comes by itself once for a launch or a return. After a cancel, Unlock asks again.
- Erasing the app's data resets it.

## Screen privacy

Off at first. iOS covers the app in the app switcher and while the screen is recorded or shared; screenshots stay possible.
Android sets `FLAG_SECURE`, which also blocks screenshots. Android sets it for the lock too: on the lock screen, and while the
app is away.

## Theme and keyboard

- The theme chosen in the app reaches the system's parts (`reportAppearance` in `src/app/theme/theme.ts`): at start, on
  each choice, and when the system's theme changes. The on-screen keyboard takes it from the page's `color-scheme`.
- iOS lays the keyboard over the web view and pans the page to the field. `src/app/keyboard.ts` sets `--keyboard-inset`
  from the visual viewport, so `.app` and the scrims end above the keyboard and the page stays in place. The tab bar
  hides meanwhile. Android with `adjustResize` makes the page smaller itself; the inset then stays 0.

## The scanner

The web view's camera (`getUserMedia`) and jsQR, so there is no native code in it. It reads a frame every 200 ms. A profile's
code opens the profile over the camera; another code gets a hint until it has been away for a second. The camera is off while
the app is not in use. It is offered on phones and tablets only: macOS ends an app that uses the camera without saying why in
its Info.plist.

## A copied secret

`Phone::copy_secret(text, seconds)`, which the back end's `copySecretText` calls (see [key-export](../../docs/key-export.md)).
iOS lets the clipboard item expire then and keeps it off Universal Clipboard (`expirationDate`, `localOnly`). Android marks it
sensitive and clears it then, unless something else was copied since. The page has no command of its own here.

## Links

| Link | Opens |
| --- | --- |
| `https://on.peoples.chat/npub1…`, `/nprofile1…` | A profile |
| `peopleschat://profile/…`, `marmot://profile/…` (`npub`, `nprofile` or hex), and without `profile/` | A profile |
| `nostr:npub1…`, `nostr:nprofile1…` | A profile |
| `peopleschat://chat/…`, `marmot://chat/…` (a group id in hex) | A chat that an account on this device has |

- Relays in an `nprofile` are dropped. Nothing is fetched before the profile is shown.
- A chat opens in the active account if it has it, else in the only one that has it, else the user chooses.
- A link waits until somebody is signed in and the app is unlocked. A newer one replaces it.
- The system hands links to Tauri (`RunEvent::Opened`); `project.yml` and `AndroidManifest.xml` name the schemes. For the web
  address there has to be `apple-app-site-association` and `assetlinks.json` on the domain, and on iOS the
  `com.apple.developer.associated-domains` entitlement (`applinks:on.peoples.chat`, #371) in a build signed with the team
  that file names.
- The whole link reaches the page, the part after `#` too: an invite link's token (docs/invite-protocol.md). The system
  gives it with the rest, at a cold start as well.
- On a computer the same schemes come as a launch's argument or the system's event, and a second launch hands its link to the running app: see [desktop.md](../../docs/desktop.md).

## Commands

| Command | What it does |
| --- | --- |
| `phoneSystem()` | `ios`, `android`, or none on a computer |
| `lockCapability()` | `{ available, biometry }`; none when the phone did not answer. A computer answers for its own prompt |
| `openAppLock(reason)`, `requestUnlock()`, `setAppLockEnabled(enabled)`, `setAppLockGrace(seconds)`, `setHideContent(hide)` | The app lock (`api/lock.rs`). It asks the system for the owner with the phone's own prompt, or the computer's, and tells it what is to be kept from sight (`{ hideContent, lock, locked }`); a page cannot ask the system either |
| `hideScreenWhileShown()`, `showScreenAgain(hider)` | A screen that keeps itself from sight whatever the setting says |
| `releaseCover(cover)` | Takes away the cover of that change |
| `setAppearance({ theme, dark })` | The app's theme for what the system draws: iOS sets the windows' style (status bar, cover), Android the bars' icons by `dark`; a computer sets the window's theme (title bar) |
| `cameraAccess()`, `openAppSettings()` | The camera's permission, and where to change it |
| `takeOpenedLink()` | The link that waits, once |
| `resolveLink(text)` | What a link, a scanned code or a pasted text names: a profile, an invite, a chat, a chat that cannot be, or nothing of ours. The page reads no link |
| `chatLinkDestination(groupIdHex, activeAccountRef)` | The account a link to a chat opens it in: the active one when it has the chat, else the only one that has it; several are for the user to choose among |

Events: `scenePhaseChanged` (`{ change: { phase, atMs, cover } }`) and `linkOpened`.
