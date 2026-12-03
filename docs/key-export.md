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
