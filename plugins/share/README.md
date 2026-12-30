# Share

The system's share sheet, for attachments and links, the phone's own picker of photos and videos, the newest photos and
videos for the attach sheet, its photo library to save to, and on Android what other apps share with this one.

| Where | What it holds |
| --- | --- |
| `plugins/share/src/lib.rs` | `Share`: what the back end calls. On a computer everything answers `Unsupported`, but the Mac's picker |
| `plugins/share/ios`, `plugins/share/android` | The native sides. The page cannot call them |
| `plugins/share/Package.swift`, `macos/Picker/PhotosPicker.swift` | The Mac's Photos picker (#1078), a Swift package that `build.rs` builds and links for macOS only, with the iOS picker's configuration and copies |
| `plugins/share/src/macos.rs` | Rust's side of it: one C function; what was chosen as it closes, then its answer in the iOS plugin's JSON (`follow_pick`). `copy_as_picked` hands files through the same copies, for tests |
| `plugins/share/ios/Sources/Shrink/VideoShrink.swift`, `src/shrink.rs` | A video made at most 720p and about 2.5 Mbit/s with AVFoundation before it is staged (#1084, see [uploads](../../docs/uploads.md)): one Swift file that both packages build, and one C function for Rust. `macos/Picker/SampleVideos.swift` makes and looks at films for the back end's tests |
| `core/crates/domain/src/media/share.rs` | What a share must have and the type it names; the picked copies |
| `core/crates/domain/src/api/share.rs` | The commands |
| `core/crates/domain/src/ports/picker.rs`, `src-tauri/src/plugins/share.rs` | What the core asks the system (`Picker`), and the plugin behind it for the app |
| `src/features/share/shareOut.ts` | An attachment or a text to the sheet, and what the user is told |
| `src/features/share/pickMedia.ts` | The picker, and its files as the composer takes them |
| `src/features/share/useShareCapability.ts`, `useShareText.ts` | Whether there is a sheet and a picker; a text to the sheet |

`?phone` or `?phone=android` in the address of the browser build gives the fake both; a computer has neither, but `?dialog` (the app on a Mac) has the
Photos picker, and `?dialog&computer=windows` only the open panel.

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

## Save to phone (#1063)

- The viewer's Save to phone puts the picture or film into the phone's photo library, as White Noise Android's viewer saves
  to the gallery (`MediaViewer.kt`, `MediaStoreSave.kt`). White Noise iOS has no such save: it hands the file to the share
  sheet. The page lends a copy (`openAttachmentHandoff`) and names it by its lease, as for the sheet; the copy is released
  when the library or the sheet has answered.
- Only what the photo libraries of both systems show goes there: JPEG, PNG, GIF, HEIC, HEIF and WebP pictures, MP4,
  QuickTime and M4V films (`PHOTO_LIBRARY_TYPES` in `core/crates/domain/src/api/share.rs`). Anything else answers
  `unsupported` before the system is asked.
- iOS: add-only access (`PHPhotoLibrary.requestAuthorization(for: .addOnly)`), which the system asks for at the first save,
  with `NSPhotoLibraryAddUsageDescription`. The app cannot see the library. The file is copied in as a photo or video
  resource under its own name.
- Android 10 and later: MediaStore, into `Pictures/peoples.chat` or `Movies/peoples.chat`, which needs no permission. The
  entry stays pending until it is written whole, and is deleted when any step fails. Android 9 and older would need the
  storage permission, which the app does not ask for: there it answers `denied`.
- Refused (`denied`) or `unsupported`: the same copy goes to the share sheet, where the system's Save Image and Save to Files
  are. Saved: "Saved to Photos" (iOS) or "Saved to gallery" (Android, White Noise's `media_saved`). The library did not take
  it: "Couldn't save media." A lease that is not lent: "Attachment couldn’t be read".

## The photo picker

- Photos and Videos in the composer's + opens the phone's own picker where there is one, and the Photos picker on a Mac with
  macOS 13 or later (#1078); else the computer's open panel (Windows, Linux, older Macs) or the web view's file field. Files
  keeps the open panel on every computer. It needs no permission: the system shows the library, and the app gets only what was
  picked. The Mac's picker runs out of process too, so the App Store sandbox needs no Photos entitlement for it.
- It is opened for the room the message has left (10 attachments in all), at least one, in the order picked. iOS and macOS:
  `PHPickerViewController` (images and videos, `compatible`: a HEIC picture comes as JPEG; a film as itself); on a Mac a sheet
  on the app's window, with Cancel and Add. Android: the photo picker (`PickVisualMedia`), which falls back to the system's
  document picker before Android 13.
- The Mac's copies go into `<bundle id>/picked/<uuid>/<name>` in the user's temporary folder (other apps of the user share it
  outside the sandbox); what an earlier run left is deleted before the first pick of the next.
- The Mac's picker closes first and copies afterwards, which takes a while for a video (`compatible` can convert it). As it
  closes it tells what was chosen (`mediaPickChosen`, `{ kinds: ["image" | "video"] }`), and the composer shows a tile for
  each ("Adding photo…", "Adding video…") until the files come; one taken out meanwhile is deleted when it comes. It answers
  once: the picker acts on the first Add or Cancel it is told, and does not open again until its copies are answered; the
  composer does not ask for it again meanwhile, and takes each tile's file once (#1078: a video arrived twice). A phone's
  picker answers as it closes, without the event.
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
| `shareCapability()` | `{ share, pickMedia, chooseFiles }`: the sheet and the picker on phones; the open panel on a computer, and the Photos picker besides on macOS 13 and later |
| `shareOut({ text, leases, title })` | The sheet: `shared` (`completed`), `noTarget`, `unsupported` (also blank text and no lease), `failed`, `notLent` (a lease the back end did not lend; nothing shared) |
| `saveToPhotos(lease)` | A lent picture or film into the photo library: `saved`, `denied` (refused, or Android 9 and older), `unsupported` (a computer, or a type the library does not show), `failed`, `notLent` |
| `pickMedia(limit)` | `picked` (`files`: `{ handle, fileName, mediaType, byteCount }`, `failed`), `unsupported` or `failed`. No files: the user cancelled. On a Mac, the event `mediaPickChosen` comes first, as the picker closes |
| `recentMedia()` | The newest 20 photos and videos: `recent` (`access`: `full`, `limited` or `denied`; `items`: `{ token, video, durationMs, thumbnail }`), `unsupported` (a computer) or `failed`. Asks for the library the first time |
| `pickRecentMedia(token)` | One of them copied into the app, as `pickMedia` answers; `failed` for a token not of the newest listing |
| `releasePickedMedia(handle)` | Deletes a picked copy. False when it is none of the picker's |
| `takeIncomingShare()` | What another app shared and waits, once: `{ text, files, failed }`, or null |

Event: `shareReceived` (`{}`), on Android.

## A video made smaller (Android, #1085)

The back end, not the page, calls `Share::shrink_video(job, source, target, on_progress)` when a picked or shared video goes
into a draft ([uploads](../../docs/uploads.md)), and `cancel_video_shrink(job)` when its transfer is cancelled. The native side
(`VideoShrink.kt`) reads the size as shown and the bit rate (`MediaMetadataRetriever`), answers `kept` for one at most 1280 px
on its long side and 2.692 Mbit/s, and otherwise encodes it with Media3's Transformer (`androidx.media3:media3-transformer`
1.11.1, the Media3 White Noise Android plays video with) into 720p H.264 at 2.5 Mbit/s and AAC, writing no metadata but the
rotation. Progress goes to a channel five times a second; `cancelled` when stopped; rejected when it could not be encoded,
with the target deleted. iOS and computers answer `Unsupported`: a Mac and an iPhone encode with AVFoundation through
`shrink::shrink_video` instead (#1084, the table above). `VideoShrinkPolicyTest` (JVM) checks the sizes and the
rule; `VideoShrinkDeviceTest` (on a phone or emulator) encodes a generated 1080p clip.

## Not here

- Saving a file that is no picture or film to a folder on a phone: it goes to the share sheet (Save to Files).
