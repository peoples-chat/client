# Backing up the profile

Settings → the profile row at the top → **Back up your profile** (the revised m-profile's row, since #1001; called so since
#410, UI spec U8, board 7.9.2), a page of the same name that is the export itself (the revised `m-key-export`, 5.1.l, since
#1052; board 7.9.3), with the public and the private key behind "More options" (5.1.n). The app says "profile key", not
"account key", since #1051. A profile whose key this device does not hold keeps the row's old name, **Profile key**, and no
state. The same page is also Settings → Advanced → **Profile key and ID** (since #415, UI spec U13; Advanced is the home's
last row since #530, no longer under Privacy), whose row says "See your public ID"; back leads to the row it was opened
from. Checked against the code on 12 December 2026 (#410, #415, #530).

| Where | What it holds |
| --- | --- |
| `src/features/settings/account/ProfileKeyPage.tsx` | The page the row opens |
| `src/features/settings/account/Keys.tsx` | The export, the protected copy's sheet (QR code and text), and the keys behind More options |
| `src/features/settings/account/backup.ts` | What this device knows of each profile's backup, and when the chat list offers it |
| `src/features/chats/BackupCard.tsx` | The chat list's card "Back up your profile" |
| `src/features/settings/account/rules.ts` | The password's minimum, and what a saved file tells the user |
| `src/features/profile/qrCode.ts` | The QR encoder (byte mode, level M, versions 1 to 9: up to 180 bytes) |
| `core/crates/domain/src/api/key_export.rs` | `saveAccountKey`, `copySecretText` |
| `core/crates/domain/src/identity/key_export/` | The file (`file.rs`), the work of saving it through the computer's save panel or the phone's share sheet (`mod.rs`), and when a copied key is taken off the clipboard again (`clipboard.rs`) |
| `src-tauri/src/key_export/` | The system's clipboard of a computer (`clipboard.rs`) |
| `plugins/phone` | `copySecret`: the phone's clipboard |
| `core/crates/domain/src/identity/onboarding/protected_key.rs` | `openProtectedKey`: the protected copy opened at sign-in (#1010) |

## The export

The page opens on the export, in place: no sheet and no choice of a kind of copy.

- One kind of copy is exported: **protected with a password** (NIP-49, `ncryptsec1…`, made by MDK). The plain key (`nsec1…`) is
  not exported; it is only shown or copied under More options (below). Until #1052 the export was a sheet with two kinds of
  copy, "Protected with a password" and "Plain key"; their strings are still in the catalogue, unused.
- First a neutral card, not a warning (#410): "Why back up", saying:
  "Your profile lives on this device only. With a saved copy and its password you can sign in again on a new device. Keep the copy offline: with its password, anyone can act as you."
  Under it the backup's state, as the row in Profile says it (below). Then the field "Password for the copy".
- The password must be at least 12 characters, counted as the user sees them (an emoji is one), typed once (the design).
  Its helper says "You need it to open the copy. Nobody can reset it.", and "Use at least 12 characters…" while it is too
  short. White Noise has no minimum and asks for it twice.
- Two buttons, enabled once the password is long enough: **Save as a file** and **Show as a QR code**.
- **Save as a file**: `saveAccountKey(accountRef, passphrase, fileName, title)`. The back end makes the copy and writes it; the
  page gives the password and the name only, and never learns a key or a path. The name the page offers is
  "peoples.chat profile key"; the back end (`file_name` in `file.rs`) makes it safe and adds `.txt`.
  - A computer: the system's save panel, opened in Documents, offering `peoples.chat profile key.txt`. The file holds the key on
    one line and a newline (White Noise Mac's `PrivateKeyExport.swift`), is staged in the chosen folder so the name never holds
    half a key, refuses a link at that name, and only its owner may read it (0600 on macOS and Linux). Saved: a toast "Saved as
    “name”.". A closed panel says nothing.
  - A phone: the file is written in the app's caches (`key-export/<random>/`), handed to the share sheet (Save to Files, AirDrop,
    a password manager…), and deleted when the sheet answers. Whatever a sheet still had when the app ended is deleted at the
    next launch. No target: "No share target available". Not written or not opened: "Couldn’t save the file. Try again."
  - The page stays where it is after either; there is nothing to close.
- **Show as a QR code**: a sheet "Protected copy" with the copy as a code of 53 modules (version 9), black on white in both
  themes, the hint "Scan it with your other device. It opens there with the password.", and the copy's text with a copy
  button below. #1010 scans this code at sign-in.
- The password is emptied however an action ends; the copy shown is let go of when its sheet closes.

## What the device remembers of a backup (#410)

White Noise keeps no record of an export. peoples.chat keeps one per profile (by `accountIdHex`), on this device only, in the
core's `backups.json` beside MDK's folder; 0.1.16 kept it in the web view's storage under `profile.backup`, which the core
takes over once. It goes when the profile leaves the device, and with an erase.

- **Backed up**: how and when. A file counts once it was saved, or a phone's share target took it (`done` in
  `keyFileMessage`); a closed panel or sheet, no target or a failure do not. A QR code counts once it is shown. The latest one
  is kept.
- **The first real chat**: when the core first saw a chat other than the note to self with a message sent or received in
  it, among the newest active and archived chats, while the profile is open. It looks for it only until it is recorded.
- **Offered**: when the chat list showed its card.

The row in Profile says one of these, the day in the app's language; the page says the same under its card:

- "Not backed up yet. Your profile key is only on this device."
- "Backed up on {day}, saved as a file."
- "Backed up on {day}, shown as a QR code."

### The card on the chat list

"Back up your profile", "Save a copy of your profile key, so you can sign in again if you lose this device.", with
**Not now** and **Back up** (which opens the page, with back leading to Profile). It is one of the list's cards (#409,
`listCard.ts`): after the device, missing messages, the card about people and notifications that are off.

- Not before the first real chat; then once; once more a week after it was first shown; after that only the row in Profile.
- Never once the profile is backed up (it goes at once when that happens), and never for a key this device does not hold.
- Shown counts as offered, however it ends. Not now puts it away until the list is opened again; since it was shown, that
  next time is a week on.

## More options: the keys themselves

A row "More options" ("Public key and unprotected profile key") under the export opens, in place:

- **Public key**: the `npub`, cut in the middle where there is no room, with the ordinary copy button.
- **Unprotected profile key**: dots, with Copy and Show. Each first asks White Noise's question in our words ("Copy your
  profile key?" / "Show your profile key?", "Keep this key safe and don’t share it with anyone…"); Show then shows the
  `nsec` until hidden again. A copy goes through `copySecretText` (below) and the hint says "Copied. It leaves the clipboard
  in two minutes."

A profile whose key is not on this device has no export: the page shows the public key, and either the remote signer's
section or "This profile can’t give out its profile key."

Since #411 (UI spec U9) the page says "profile key" where White Noise says "private key", and "Back up your profile" where
it says export.

## Signing in with the protected copy (#1010)

Welcome back (`src/features/onboarding/setup/SignInScreen.tsx`) takes the protected copy as well as a plain key, so a new
device gets the key without typing it, and then goes on to the setup and the emoji device link as with a plain key.

- **Paste** it in the key's field (the paste button or the keyboard), **Open a file** (the file Save as a file wrote: at most
  4 KB of text, read in the page), or, on a phone, **Scan a QR code** (the code Show as a QR code shows; the scanner of
  `src/features/lock/scanner/`, with its camera states). Spaces, line breaks, upper case and `nostr:` in front do not matter.
  A scanned or opened plain key only fills the field, as White Noise's `IdentityEntryForm.kt`; a protected copy goes to its
  password at once.
- **The password step** sends the copy and the password to `openProtectedKey(text, password)`
  (`core/crates/domain/src/identity/onboarding/protected_key.rs`), which opens it with NIP-49 off the async workers and answers `opened` with the
  `nsec`, `wrongPassword`, `notAKey` or `unsupported` (scrypt's `LOG_N` above 18, about 256 MB; MDK's own copies use 18). The
  page then signs in with the `nsec` through `beginOnboarding`, as a typed key.
- A wrong password stays on the step with an empty field. A copy that is no key, or cannot be opened here, goes back to the
  key's field with the reason. The password is emptied as soon as it is sent; neither it nor the key is logged, kept, put in
  the address or in a toast, and the outcome's `Debug` hides the key.
- Shape only in the page (`protectedKey` in `nsec.ts`, as White Noise's `IdentityEntryInput.kt`): `ncryptsec1` and 50 to 300
  of bech32's letters. The back end decides.

## The clipboard

Every copy of a private key, plain or protected, goes through `copySecretText(text)`: never through the web view's
clipboard. It answers `copied` (with `seconds: 120`) or `failed`.

- iOS: `UIPasteboard` with `expirationDate` two minutes on and `localOnly` (not to other devices through Universal Clipboard), as
  White Noise's `SensitiveClipboard.swift`. The system removes it, also when the app is not running.
- Android: marked sensitive (`EXTRA_IS_SENSITIVE`: keyboards and the system's preview do not show it), and cleared after two
  minutes if it is still the copy; a clip the app cannot read then is cleared anyway, as White Noise's `Clipboard.kt`. A later
  copy replaces the pending clear.
- A computer (`arboard`): kept out of clipboard history (macOS's `org.nspasteboard.ConcealedType`, Windows's history and cloud
  clipboard, the password-manager hint of Linux clipboard managers), and cleared after two minutes if the clipboard still holds it (compared by its
  SHA-256; the key is not kept). What the user copied since stays. Quitting the app clears it too.

## Not here

- "Back up my messages every day" (board 7.9.3) is U36.
- The password is typed once (#976), where board 7.9.3 draws it typed twice, as White Noise asks it: open decision 29.

- The design's note about recovery words ("To bring your chat history as well, keep your recovery words.") waits for
  recovery words (P20); it would point at nothing.
- Android: the pending clear lives in the app's process, where White Noise uses WorkManager. If Android ends the process within
  the two minutes, the key stays until Android's own clipboard timeout (Android 13 and later clear it after an hour).
- Linux under Wayland without XWayland: `arboard` is built without its Wayland feature, so copying fails and says so.
