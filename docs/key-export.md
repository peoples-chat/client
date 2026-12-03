# Exporting the account key

Settings → Account → Export account key (board 1.8.4, `m-key-export`), and the private key's copy button above it.

| Where | What it holds |
| --- | --- |
| `src/features/settings/account/Keys.tsx` | The keys, the export sheet, and the copy as a QR code or text |
| `src/features/settings/account/rules.ts` | The password's minimum, and what a saved file tells the user |
| `src/features/profile/qrCode.ts` | The QR encoder (byte mode, level M, versions 1 to 9: up to 180 bytes) |
| `src-tauri/src/key_export/` | The file (`file.rs`), the clipboard (`clipboard.rs`), and the commands' work (`mod.rs`) |
| `src-tauri/src/commands/key_export.rs` | `saveAccountKey`, `copySecretText` |
| `plugins/phone` | `copySecret`: the phone's clipboard |
| `src-tauri/src/onboarding/protected_key.rs` | `openProtectedKey`: the protected copy opened at sign-in (#1010) |

## The export

- Two kinds of copy, as the design: **Protected with a password** (NIP-49, `ncryptsec1…`, made by MDK) and **Plain key**
  (`nsec1…`), which is shown as text only after the question White Noise asks.
- The protected copy takes a password of at least 12 characters, counted as the user sees them (an emoji is one), typed once
  (the design). White Noise has no minimum and asks for it twice.
- **Save as a file**: `saveAccountKey(accountRef, passphrase, fileName, title)`. The back end makes the copy and writes it; the
  page gives the password and the name only, and never learns a key or a path.
  - A computer: the system's save panel, opened in Documents, offering `peoples.chat account key.txt`. The file holds the key on
    one line and a newline (White Noise Mac's `PrivateKeyExport.swift`), is staged in the chosen folder so the name never holds
    half a key, refuses a link at that name, and only its owner may read it (0600 on macOS and Linux). Saved: "Saved as
    “name”." and the export closes. A closed panel says nothing.
  - A phone: the file is written in the app's caches (`key-export/<random>/`), handed to the share sheet (Save to Files, AirDrop,
    a password manager…), and deleted when the sheet answers. Whatever a sheet still had when the app ended is deleted at the
    next launch. When the user chose a target, the export closes; Android cannot tell and always closes. No target: "No share
    target available". Not written or not opened: "Couldn’t save the file. Try again."
- **Show as a QR code**: the protected copy as a code of 53 modules (version 9), black on white in both themes, with its text
  and a copy button below. Only the protected copy has a code (#1010 scans it at sign-in).
- The password is emptied however an action ends; the copy shown is let go of when its sheet closes.

## Signing in with the protected copy (#1010)

Welcome back (`src/features/onboarding/setup/SignInScreen.tsx`) takes the protected copy as well as a plain key, so a new
device gets the key without typing it, and then goes on to the setup and the emoji device link as with a plain key.

- **Paste** it in the key's field (the paste button or the keyboard), **Open a file** (the file Save as a file wrote: at most
  4 KB of text, read in the page), or, on a phone, **Scan a QR code** (the code Show as a QR code shows; the scanner of
  `src/features/lock/scanner/`, with its camera states). Spaces, line breaks, upper case and `nostr:` in front do not matter.
  A scanned or opened plain key only fills the field, as White Noise's `IdentityEntryForm.kt`; a protected copy goes to its
  password at once.
- **The password step** sends the copy and the password to `openProtectedKey(text, password)`
  (`src-tauri/src/onboarding/protected_key.rs`), which opens it with NIP-49 off the async workers and answers `opened` with the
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

- The design's note about recovery words ("To bring your chat history as well, keep your recovery words.") waits for
  recovery words (P20); it would point at nothing.
- Android: the pending clear lives in the app's process, where White Noise uses WorkManager. If Android ends the process within
  the two minutes, the key stays until Android's own clipboard timeout (Android 13 and later clear it after an hour).
- Linux under Wayland without XWayland: `arboard` is built without its Wayland feature, so copying fails and says so.
