# Share

The system's share sheet, for attachments and links, the phone's own picker of photos and videos, the newest photos and
videos for the attach sheet, and on Android what other apps share with this one.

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
- The page names a copy by its lease only (#934), as White Noise's `PrivateShareLeases.kt` serves only leased files. The back
  end looks each up among the leases the active account's scope lent and has not taken back, and gives the native side the
  copy's path, name and type from there. A lease it did not lend, or a path, answers `notLent` and opens no sheet: "Attachment
  couldn’t be read". The page is never told where a copy is.

## The photo picker

- Photos and Videos in the composer's + opens the phone's own picker where there is one, else the web view's file field (as
  before). It needs no permission: the system shows the library, and the app gets only what was picked.
- It is opened for the room the message has left (10 attachments in all), at least one, in the order picked. iOS:
  `PHPickerViewController` (images and videos, `compatible`: a HEIC picture comes as JPEG). Android: the photo picker
  (`PickVisualMedia`), which falls back to the system's document picker before Android 13.
- Each is copied into the app's caches (`picked/<uuid>/<name>`). The page gets a handle for it (`picked-<n>`), not its path,
  and it goes into the draft by that handle (`{ type: "picked", handle }`), so it is not read into the page and can be as large
  as any file (512 MiB) instead of the 50 MiB the web view carries. A handle the back end did not give is refused (#934). The
  copy is deleted once it is in the draft, refused, or not wanted; what is left is deleted at the next launch. Only the
  picker's copies can be deleted through `releasePickedMedia`.
- What was picked but could not be read: "Couldn't read this file. Select it again." The rest is added. When the picker did not
  open: "Couldn’t open the photo library".

## Recent photos (#1062)

- The phone's drawer of + shows the newest 20 photos and videos of the library in a row above its options, as m-attach draws
  it (84 px squares, a video with its length). White Noise has no such row and reads no library: it is the design's.
- They are read each time the drawer opens (`recentMedia`), never at launch and never on a computer, whose menu has no row.
  The first time, the system asks for the library. iOS: `PHPhotoLibrary.requestAuthorization(for: .readWrite)`, once by
  nature; `PHPhotoLibraryPreventAutomaticLimitedAccessAlert` keeps iOS from offering to choose more at each launch. Android:
  `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO` (13), with `READ_MEDIA_VISUAL_USER_SELECTED` from 14, or `READ_EXTERNAL_STORAGE`
  up to 12; asked once (the plugin remembers it), so a refusal is not asked again at each opening.
- With limited access (iOS 14, Android 14) the library gives only what the user chose, and the row shows only that. Refused,
  there is no row; the options stay, and Photos and videos still opens the picker, which needs no access.
- Newest first by when they were taken (iOS `creationDate`) or added (Android `DATE_ADDED`). Each comes with a 192-pixel JPEG
  as a data URL; one without is left out. The back end names each by a token (`recent-<n>`), never by the library's id, and
  keeps the ids of the newest listing only: a token of an older one, or one it did not give, is refused.
- A press closes the drawer and copies that one (`pickRecentMedia`) into the picker's folder, as the picker copies (iOS: the
  edited version where there is one, HEIC as JPEG); it goes into the draft by its handle as the picker's do. Not readable:
  "Couldn't read this file. Select it again."

## Sharing in (Android)

- The main activity takes `SEND` and `SEND_MULTIPLE` of any type (`src-tauri/gen/android/.../AndroidManifest.xml`). The text
  (when not blank) and the streams (`EXTRA_STREAM`, else `ClipData`, without blanks and repeats) are read as White Noise's
  `SharePayload.kt` reads them. Only `content:` streams of other apps are copied, once, into the picker's folder; the others
  count as unreadable. A share is handled once: a recreated activity does not share it again.
- The copies keep White Noise's bounds (`ShareFileImporter.kt`, `ShareImportLimits.kt`, `PrivateShareFiles.kt`), because they
  are made before the user has unlocked the app or chosen a chat (#934):
  - at most the composer's 10 streams; the rest count as unreadable;
  - a picture up to 64 MiB, any other file up to 512 MiB less 16; an empty one is unreadable;
  - all of them, each with its 16 bytes of tag, within MDK's 900 MiB, and never into the last 64 MiB of free space;
  - one deadline of four minutes for the whole share (60 s for each 256 MiB of the budget); a copy still running then is
    dropped;
  - names without path or control characters, at most 120 characters, a short extension kept (`sanitizeShareFilename`).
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
| `shareOut({ text, leases, title })` | The sheet: `shared` (`completed`), `noTarget`, `unsupported` (also blank text and no lease), `failed`, `notLent` (a lease the back end did not lend; nothing shared) |
| `pickMedia(limit)` | `picked` (`files`: `{ handle, fileName, mediaType, byteCount }`, `failed`), `unsupported` or `failed`. No files: the user cancelled |
| `recentMedia()` | The newest 20 photos and videos: `recent` (`access`: `full`, `limited` or `denied`; `items`: `{ token, video, durationMs, thumbnail }`), `unsupported` (a computer) or `failed`. Asks for the library the first time |
| `pickRecentMedia(token)` | One of them copied into the app, as `pickMedia` answers; `failed` for a token not of the newest listing |
| `releasePickedMedia(handle)` | Deletes a picked copy. False when it is none of the picker's |
| `takeIncomingShare()` | What another app shared and waits, once: `{ text, files, failed }`, or null |

Event: `shareReceived` (`{}`), on Android.

## Not here

- Saving to the photo library or a folder: Save in the viewer still says it cannot (#251).
