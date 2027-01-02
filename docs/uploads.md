# Attachments: sending

`core/crates/domain/src/api/media_write.rs` has the commands, `core/crates/domain/src/media/write/` what they do, and
`src/backend/uploads.ts` what screens do with them. What is done to an attachment's bytes before it goes (its kind, the
smaller picture, the ThumbHash, the waveform, a video's size, the limits) is the crate `pc-media`, `core/crates/media/src/`. Reading attachments is in [attachments.md](attachments.md).

An attachment goes into the conversation's draft first, made ready as White Noise iOS makes it. When the user sends, the
draft's attachments are uploaded, and the draft is sent with them and its text. MDK copies each attachment into its own
encrypted store, encrypts and uploads it, and keeps the draft; nothing is kept beside it.

| File | What it holds |
| --- | --- |
| `prepare.rs` | What an attachment becomes: pictures, GIFs, sound, videos and documents. The private copies for MDK |
| `kinds.rs` | Kinds of attachment, which types can be sent, and their names |
| `quality.rs` | `standard` and `high`: the size and JPEG quality of pictures, the bit rate of voice notes |
| `thumbhash.rs` | The small blurred picture sent beside a picture, and decoding one that came |
| `waveform.rs` | The 36 heights of a sound's waveform |
| `video_dim.rs` | A video's size as shown, from its MP4 or QuickTime track header |
| `shrink.rs`, `shrink_apple.rs` | A video made at most 720p and about 2.5 Mbit/s first: when, its progress and cancel (#1085); AVFoundation's encoder (#1084) |
| `limits.rs` | Sizes, alone and together; how far an upload is |
| `uploads.rs` | An account's transfers and the uploads that wait for their send |
| `flow.rs` | Into the draft, to the media servers, out with the draft |

## Commands

They take the scope's id, as those in [messages.md](messages.md), and fail with an `OpenError`. A revision is a draft's, as
there: one that is not the current one is `MessageDraftRevisionConflict`.

| Command | What it does |
| --- | --- |
| `mediaUploadLimits()` | The sizes and counts. The composer refuses a file before it is read by them (below); no caller in the app |
| `addComposerAttachments(scopeId, groupIdHex, files, inline, replacing)` | The composer takes files by name, type and size, before they are read: a tile's id for each it took, null for each it refused (`rejections` in its state). `inline`: they come as bytes from the web view |
| `stageComposerAttachment(scopeId, groupIdHex, id, source, quality)` | The file of a tile, into the draft as `stageDraftAttachment` adds one; sound in place of the text and the earlier sound. The tile shows how far it is |
| `reserveComposerAttachments(scopeId, groupIdHex, kinds)` | Tiles for what the Mac's picker still copies (#1078); `addComposerAttachments` takes their place |
| `removeComposerAttachment(scopeId, groupIdHex, id)` | Takes an attachment out of the draft, cancels one on its way in, or takes a tile of the picker away |
| `dismissComposerRejection(scopeId, groupIdHex, id)` | A refusal the user has read |
| `beginComposerVoiceHold(scopeId, groupIdHex)` | A hold on the microphone began: what the composer has now decides whether its recording is sent at once |
| `addComposerVoiceNote(scopeId, groupIdHex, recording, sendsWhenReady, editing, quality)` | A recording into the draft as its voice note, in place of the text and of an earlier sound: `added` with its id and whether to send it now, `limitReached`, `refused` or `cancelled`. `recording` is `{ source, mediaType, durationSeconds, levels }`: the levels the recorder measured each 40 ms, of which the core keeps the loudest of each of 36 parts as the waveform (`waveform::from_levels`) |
| `voiceBitsPerSecond()` | What a voice note is recorded at, by the saved `sendQuality`: 64 kbit/s at Standard, 96 at High (`api/settings.rs`) |
| `stageDraftAttachment(scopeId, revision, request, transferId)` | Makes an attachment ready and adds it to the draft, after its others: `staged` with the new draft, `refused`, or `cancelled` |
| `uploadDraftAttachments(scopeId, revision, attachmentIds, transferId)` | Uploads the draft's attachments in this order: `uploaded` with `uploadId`, `refused`, or `cancelled` |
| `sendMessageDraftWithUploads(scopeId, revision, uploadId, clientToken)` | Sends the draft with them and clears it |
| `releaseDraftUpload(scopeId, uploadId)` | Forgets an upload |
| `draftTransferProgress(scopeId, transferId)` | `{ processedBytes, fraction }`, or null when nothing of that name is under way |
| `cancelDraftTransfer(scopeId, transferId)` | Cancels a copy or an upload |
| `readDraftAttachment(scopeId, revision, attachmentId, offset, limit)` | Up to 1 MiB of a draft's attachment as base64, for its preview. Null when there is none; empty at the end |
| `chooseAttachmentFiles(kind, filterName)` | A computer's open panel for the + menu (no scope): `chosen` with `{ handle, fileName, mediaType, byteCount }` for each file and how many `failed`, `unsupported` on a phone, or `failed` |
| `releaseChosenFile(handle)` | Gives back a handle the draft will not take; the file stays where it is |

Adding, uploading and sending are what the user asks for, and bring a suspended runtime back.

- `transferId` is a name of its own for each copy or upload (`crypto.randomUUID()`); one in use is `Runtime`. Cancelled, the
  command answers `cancelled` and nothing is added or sent. A send cannot be cancelled once MDK stores the message.
- Progress: a copy counts the bytes copied. An upload counts each attachment through copying, encrypting and sending, each
  over the whole file, so `fraction` is `processedBytes / (3 × (size + 16))`; with more than one attachment MDK counts only
  the furthest, and `fraction` is null. Ask four times a second, as White Noise does.
- The references an upload makes hold the attachments' keys: they stay in Rust, under `uploadId`, until it is released or the
  account's scope ends. The last 32 are kept. The same send with the same token answers as the first time while the upload is
  kept.
- `uploadDraftAttachments` uploads only. A draft with attachments is sent with `sendMessageDraftWithUploads`. An upload of another chat or one that is not known
  is `InvalidMessageDraft`. What MDK says about the media is `InvalidMediaReference`, as in White Noise.
- Removing an attachment is a save of the draft with `{ type: "removed", id }` ([messages.md](messages.md)).

The page calls none of the draft's commands above any more: the core's composer does, and asks for a copy's progress every
250 ms. `uploads.ts` has `bytesSource(blob)`, which makes bytes of a paste, a drop or a recording. `attachmentRefusalText(refusal)`
(`src/i18n/attachmentRefusal.ts`) gives White Noise's sentence. The composer no longer uploads and sends a draft itself: it
sends behind the screen, below. `uploadDraftAttachments` and `sendMessageDraftWithUploads` stay, with no caller in the app.

## Sending behind the screen (#1080)

`core/crates/domain/src/media/write/outbox.rs` is each account's outbox, in `<app data>/MediaOutbox/<account id>/`. Its commands:

| Command | What it does |
| --- | --- |
| `sendDraftMedia(scopeId, revision, attachmentIds, outgoingId, clientToken)` | Copies the draft's attachments (MDK's `open_message_draft_attachment_handoff`, moved into `<outgoingId>/<place>`), writes the message down beside them, takes them, the text and the answer out of the draft, and sends it there. Answers at once `{ outgoing, draft }` |
| `sendOutgoingText(scopeId, groupIdHex, text, replyToMessageIdHex, outgoingId, clientToken)` | Writes a text down and sends it there, as an answer when `replyToMessageIdHex` names a message. Answers at once with it |
| `outgoingMedia(scopeId, groupIdHex)` | The chat's messages on their way: `sending`, `failed { error }` (null: the app quit while it was sent) and the last 32 `sent`, in the order they were sent |
| `retryOutgoingMedia(scopeId, outgoingId, clientToken)` | Sends a failed one again from its copies, with a new token. Null when there is no failed one |
| `discardOutgoingMedia(scopeId, outgoingId)` | Removes a failed one and its copies. False when there is none |
| `readOutgoingMedia(scopeId, outgoingId, index, offset, limit)` | Up to 1 MiB of a copy as base64, for its picture in the conversation |

- `outgoingMediaChanged { accountIdHex, groupIdHex, id }` says that one was sent, failed or is sent again.
- A text is a message without attachments: nothing is uploaded, and it is admitted with `submit_tagged_text`, or
  `submit_tagged_reply` for an answer, in the same order, so a text sent after a photo waits for the photo. A blank one is
  `InvalidMessageDraft`; one longer than `limits.messageLengthMaximum` (8 000) characters, as a reader counts them, is
  `MessageTooLong { maximum }`: it is never shortened. A chat has at most 200 still being sent
  (`GroupSendQueueFull`); failed and sent ones do not count.
- The upload is `upload_media_files_with_client_token` (upload only), and the message is admitted with
  `submit_media_attachments` in the chat's order of sends (`SendOrder`). A chat's messages go one after the other, in the
  order of their Sends; other chats do not wait. `draftTransferProgress(scopeId, outgoingId)` says how far its upload is.
- An open window has the chat's messages on their way as rows of the account's at its end (`conversation/outgoing.rs`), from
  the Send until MDK's row with the same token is there: a row is `outgoing:<outgoingId>`, its `outgoing` has the
  attachments, whether they are still being copied out of the draft (`handingOver`) and how far the upload is, in
  thousandths. The window reads that every 250 ms while one is uploaded. A window that is not at the end has none of them.
- A failure that MDK admitted all the same (`local_send_status`) counts as sent, as White Noise's `recoverSubmission`.
- Sent, the copies go. Failed, they stay until Retry or Delete. They also stay when the window is closed to the tray: the
  back end goes on. **When the app quits mid-upload**, the upload is lost (MDK keeps no half upload); when the app opens again
  the message is there as failed, with Retry, unless MDK admitted it before the quit. A text is kept the same way: then it is sent and its copies go. The
  scope's end (another account, signing out) stops the upload the same way.
- The composer sends every text this way, with or without an answer, and also what another feature made; it no longer keeps
  messages of its own while they are on their way. A text the core refuses at Send comes back into the composer when
  nothing was typed since, with the reason.
- A voice note's length and waveform are not sent this way: MDK's file upload has no field for them, as in White Noise's own
  upload without a draft (`uploadFilesWithClientToken`). Neither is shown in a bubble here.

## What an attachment becomes

`request` is `{ attachmentId, source, fileName?, mediaType?, quality?, voice?, durationSeconds?, waveformSamples? }`. The
source is a copy the photo picker made or another app shared, by the handle `pickMedia`, `pickRecentMedia` or `takeIncomingShare` gave
(`{ type: "picked", handle }`, up to 512 MiB), a file of a computer's open panel, by the handle `chooseAttachmentFiles` gave
(`{ type: "chosen", handle }`, up to 512 MiB), or bytes from the web view: a paste, a drop, a recording (`{ type: "bytes",
base64 }`, up to 50 MiB). The kind comes from `mediaType`, else from the name's extension.

On a Mac with macOS 13 or later, Photos and Videos opens the Photos picker instead (#1078, see
[share](../plugins/share/README.md)); Files keeps the open panel, and Windows and Linux use it for both.
The open panel (`core/crates/domain/src/media/write/chosen.rs`) is the Mac's `.fileImporter`: several files; Photos and Videos offers
pictures and films (`jpg`, `jpeg`, `png`, `gif`, `webp`, `heic`, `heif`, `bmp`, `tif`, `tiff`, `svg`, `mov`, `mp4`, `m4v`),
Files those and sound (`m4a`, `mp3`, `wav`, `aac`) and the documents above. The back end opens it and keeps each regular file
that can be opened under a handle; a folder or a file that cannot be read counts as `failed`. The page names only the handle,
never a path. Staging takes the handle back once, whatever comes of it; a handle it did not give, one taken already, or a path
in its place is `sourceUnavailable`.

The page never names a path (#934). A handle is looked up in the back end's table of picked copies (`PickedFiles`) or of the
open panel's files (`ChosenFiles`); one it did not give, or that was released, is `refused` as `sourceUnavailable` before
anything is read. So a script in the web view
cannot make the back end read, stage and send a file of its choosing.

| Kind | What is sent |
| --- | --- |
| Picture (any `image/` but SVG) | Decoded, turned upright by its EXIF orientation, made at most 2048 px (`high`: 4096) on its longest side and never larger, drawn over white, and encoded as JPEG at 0.85 (`high`: 0.92), then 0.73, 0.61, 0.52 until it is at most 10 MiB. Nothing of the original file is kept: place, camera, time and other metadata are gone. `dim` is `WxH`; `thumbhash` is its ThumbHash. The name ends in `.jpg` |
| Animated GIF (up to 10 MiB, 4096 px a side, 1000 frames, 32 M pixels together) | Its frames and their timing only, made at most as large as a picture, at most 10 MiB; otherwise it is a still picture |
| Sound (`audio/aac`, `mp4`, `mpeg`, `wav`, `x-m4a`, `x-wav`) | As it is, with `durationSeconds` and `waveformSamples` made 36 heights between 0.05 and 1. Without levels, a standing shape |
| Voice note (`voice: true`) | As it is, named `voice-<seconds>.m4a`, `audio/mp4` unless the recorder said another `audio/` type |
| Video (`video/mp4`, `video/quicktime`) | On Android, a Mac and an iPhone, made smaller first (below). Elsewhere as it is, up to 100 MiB (#1083). `dim` is `WxH` of the first video track as it is shown: the size in its track header (`moov/trak/tkhd`) turned by the header's matrix, so a film recorded upright on a phone is `720x1280`, not `1280x720`. A side is rounded and must be 1 to 32 768 px, as in White Noise; otherwise, or when the file has no video track that can be read, there is no `dim`. Nothing is decoded: only the boxes on the way to the track headers are read, and the movie box at most 64 MiB |
| Document (PDF, text, CSV, JSON, Markdown, YAML, XML, HTML, Office, ZIP, vCard, RTF) | As it is, in its usual type (`text/x-yaml` is `application/yaml`) |

A name keeps its last part, with only letters, digits, `.`, `_` and `-`, at most 120 characters, with an extension; without one
it is `photo-`, `audio-`, `attachment-` or `voice-` and the time.

### A video made smaller on Android (#1085)

MDK encrypts a whole file and uploads it in one request, which a large film does not survive. So on Android a video picked
(`{ type: "picked" }`: the photo picker, the recent strip, or another app's share) is encoded again before it goes into the
draft, by Media3's Transformer in the share plugin (`plugins/share/android/.../VideoShrink.kt`, `core/crates/domain/src/media/write/shrink.rs`):

- at most 1280 px on its long side as shown (720p), the aspect ratio kept, never larger than it was, both sides even;
- H.264 at 2.5 Mbit/s and AAC sound, in MP4: the name ends in `.mp4`, the type is `video/mp4`;
- no metadata but its rotation: the place, time and camera are not written.

A film already at most 1280 px on its long side and at most 2.692 Mbit/s in all (2.5 for the picture, 192 kbit/s for the
sound) goes as it is, as does one the encoder cannot read: the limits then decide. White Noise sends every film as it is; see
the pull request's differences. Windows, Linux and bytes from the web view (a drop, a paste) are not encoded; a Mac and an
iPhone, below.

The encode runs inside `stageDraftAttachment`'s transfer: `draftTransferProgress` counts it as the first 90 % of `fraction`
and the copy into the draft as the rest, and `cancelDraftTransfer` stops the encoder (the command answers `cancelled`; the
half-written file is deleted). The encoded file waits in `MediaUploads` until MDK has copied it.

### A video made smaller on a Mac and an iPhone (#1084)

The same, with AVFoundation (`plugins/share/ios/Sources/Shrink/VideoShrink.swift`, one file both systems build;
`src-tauri/src/media/write/shrink_apple.rs`), for a picked video (the Photos picker, the recent strip) and one of the Mac's
open panel (`{ type: "chosen" }`): at most 1280 px on its long side, H.264 (High, a key frame every 2 s, BT.709 colours) at
2.5 Mbit/s and AAC at 128 kbit/s (mono stays mono, more becomes stereo), in MP4, the same 2.692 Mbit/s rule for one that is
small already. Unlike Android, one that is small already is not sent as it is: its video and sound are copied as they are
(no encode) into a new MP4, so that it too has only its first video and sound tracks, its rotation and no metadata, as White
Noise's `MediaVideoMetadataStripper` makes every video. One AVFoundation cannot read goes as it is, as on Android.

- There a video may be picked up to 512 MiB less 16 (`maxVideoSourceBytes`); what it becomes must be at most 100 MiB
  (`maxVideoSendBytes`, #1083), else `attachmentTooLarge`. At 2.5 Mbit/s that is about 5 minutes; Brian's 1:49 1080p film of
  120 MB comes out under 35 MB. Elsewhere `maxVideoSourceBytes` is `maxVideoSendBytes`.
- Cancelling stops the encode at the next frame; the half-written file and the writer's own beside it are removed.

`refused` says why, and the screens show White Noise's sentence:

| `reason` | Sentence |
| --- | --- |
| `unsupportedImage` | That image could not be opened. |
| `unsupportedAttachment` | That file type is not supported. |
| `encodingFailed`, `sourceUnavailable` | That attachment could not be prepared. |
| `attachmentTooLarge` | That attachment is too large to send. (A picture's source above 50 MiB, anything else above 512 MiB less 16) |
| `exceedsTransferLimit` | One: That attachment is too large to send. More: These attachments are too large to send together. (All of a message's attachments, each with its 16 bytes of tag, above 900 MiB) |

The screens limit a message to 10 attachments, as White Noise's picker does, and a new voice note replaces the draft's earlier
sound. MDK itself takes 64.

## Files

A picked copy is read where the picker put it; MDK copies it and refuses a link or a file that changes while it is copied. New
bytes (a re-encoded picture, or what came as base64) are written to `MediaUploads` in the app's cache directory, readable by
this user only, and removed once MDK has its copy. What is older than a day there is a leftover and is removed.

## Privacy

Names, paths, bytes, references and keys are in no log, and the types have a `Debug` that shows their name only. The front end
gets an upload's names, types, sizes, `dim` and `thumbhash`, never its keys or addresses.

## The fake

It decodes nothing: a picture keeps its bytes and is named and typed as the JPEG it would become, with `dim` `1x1`; a video
has no `dim`.
`readDraftAttachment` answers the bytes an attachment came with, so a preview shows them. A picked file
has 48 000 bytes, and only a handle the fake picker or open panel gave is taken. A copy takes one step and an upload four, of
100 ms each (`FAKE_TRANSFER_STEP_MS`), so progress and cancelling can be seen. A send adds the message with its attachments,
which count as kept here, and an open window of its chat has it at its end, with each step of its upload. Its open panel (`fakeFileDialog`, `/?dialog` in the browser build) gives a photo, a 180 MB video or
a PDF and keeps each opening; without it the fake is a plain browser, whose + has the web view's file field.
