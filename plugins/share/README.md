# Share

The system's share sheet, for attachments and links, the phone's own picker of photos and videos, and on Android what
other apps share with this one.

| Where | What it holds |
| --- | --- |
| `plugins/share/src/lib.rs` | `Share`: what the back end calls. On a desktop system everything answers `Unsupported` |
| `plugins/share/ios`, `plugins/share/android` | The native sides. The page cannot call them |
| `src-tauri/src/plugins/share.rs` | What a share must have and the type it names; the picked copies |
| `src-tauri/src/commands/share.rs` | The commands |
| `src/features/share/shareOut.ts` | An attachment or a text to the sheet, and what the user is told |
| `src/features/share/pickMedia.ts` | The picker, and its files as the composer takes them |
| `src/features/share/useShareCapability.ts`, `useShareText.ts` | Whether there is a sheet and a picker; a text to the sheet |

`?phone` or `?phone=android` in the address of the browser build gives the fake both; a computer has neither.

## Sharing out

- What is shared: the picture or film in the viewer (Share, beside Save), a file from its preview (Share, in place of Save), a
  file the app cannot show (it goes to the sheet when pressed, as White Noise iOS hands such a document), and the own profile
  link (Share in the profile and in New chat).
- An attachment is shared as a copy MDK lends (`openAttachmentHandoff`, see [attachments](../../docs/attachments.md)). The
  copy is released when the sheet answers, also when that failed. One that is not here is not shared: "This attachment is not
  ready yet." No room: "This device is out of storage. Free up some space and try again." A copy that could not be protected
  (iOS): "Please try again." Anything else: "Attachment couldn’t be read".
- iOS: `UIActivityViewController`, from the middle of the app on an iPad. It answers when the user is done with it or dismissed
  it; a dismissal is no failure.
- Android, as White Noise's `OutboundShare.kt`: `ACTION_SEND` for text or one file, `ACTION_SEND_MULTIPLE` for more, with one
  type for all (itself; `image/*` for pictures of several types; else `*/*`; an invalid one is `application/octet-stream`), read
  permission granted through `ClipData`. The chooser leaves this app out. When no other app takes it: "No share target
  available"; when the chooser did not open: "Couldn’t open sharing".
- Android lends the files through its own provider (`${applicationId}.share`): read-only, name and size, only the files of the
  share under way, and only until the app is in front again. Then the copy is released. Android cannot tell whether the user
  chose an app; it answers `completed`.
- Android 11 and later show an app only the apps it names: the manifest names those that take `SEND`.
- The page gives the paths of the copies; the back end does not check them against the leases.

## The photo picker

- Photos and Videos in the composer's + opens the phone's own picker where there is one, else the web view's file field (as
  before). It needs no permission: the system shows the library, and the app gets only what was picked.
- It is opened for the room the message has left (10 attachments in all), at least one, in the order picked. iOS:
  `PHPickerViewController` (images and videos, `compatible`: a HEIC picture comes as JPEG). Android: the photo picker
  (`PickVisualMedia`), which falls back to the system's document picker before Android 13.
- Each is copied into the app's caches (`picked/<uuid>/<name>`) and goes into the draft by its path (`{ type: "file", path }`),
  so it is not read into the page and can be as large as any file (512 MiB) instead of the 50 MiB the web view carries. The copy
  is deleted once it is in the draft, refused, or not wanted; what is left is deleted at the next launch. Only the picker's
  copies can be deleted through `releasePickedMedia`.
- What was picked but could not be read: "Couldn't read this file. Select it again." The rest is added. When the picker did not
  open: "Couldn’t open the photo library".

## Sharing in (Android)

- The main activity takes `SEND` and `SEND_MULTIPLE` of any type (`src-tauri/gen/android/.../AndroidManifest.xml`). The text
  (when not blank) and the streams (`EXTRA_STREAM`, else `ClipData`, without blanks and repeats) are read as White Noise's
  `SharePayload.kt` reads them. Only `content:` streams of other apps are copied, once, into the picker's folder, each up to
  512 MiB; the others count as unreadable. A share is handled once: a recreated activity does not share it again.
- The share waits in Rust (`IncomingShares`) until the page takes it (`takeIncomingShare`, told by `shareReceived`); a newer
  one replaces it and deletes the older copies. Its files are then the picker's: `releasePickedMedia` deletes them.
- The page (`src/features/share/IncomingShare.tsx`) waits until somebody is signed in and the app is unlocked, then shows
  "Share to": the active account's chats, with search. The chosen chat opens; its composer takes the text when its field is
  empty, and the files through its own limits and sentences (`incoming.ts`, `useAttachments`). Dismissed, the copies are
  deleted. What could not be read: "Couldn't read this file. Select it again."
- What White Noise Android does besides is listed in the pull request of #258.

## Commands

| Command | What it does |
| --- | --- |
| `shareCapability()` | `{ share, pickMedia }`: both on phones, neither on a computer |
| `shareOut({ text, files, title })` | The sheet: `shared` (`completed`), `noTarget`, `unsupported` (also blank text and no file), `failed` |
| `pickMedia(limit)` | `picked` (`files`, `failed`), `unsupported` or `failed`. No files: the user cancelled |
| `releasePickedMedia(path)` | Deletes a picked copy. False when it is none of the picker's |
| `takeIncomingShare()` | What another app shared and waits, once: `{ text, files, failed }`, or null |

Event: `shareReceived` (`{}`), on Android.

## Not here

- Saving to the photo library or a folder: Save in the viewer still says it cannot (#251).
