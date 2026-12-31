# Attachments: reading

`core/crates/domain/src/api/media_read.rs` has the commands, `core/crates/domain/src/media/read/` what they take and
answer, and `src/backend/attachments.ts` what screens do with them. MDK downloads, checks, decrypts and keeps the bytes; nothing is kept
beside them. Commands name the scope's id and fail with an `OpenError`, as those in [messages.md](messages.md). Uploads are not
here.

## Places

An attachment is named by its place: `{ messageIdHex, sourceMessageIdHex, attachmentIndex }`, from a row of the timeline or an
entry of the history. The index counts the rejected ones too. The quote of an answer does not have the source's id:
`findAttachment` looks it up. At most 64 places in one call, else `InvalidMediaReference`.

| Command | What it does |
| --- | --- |
| `attachmentLocalAssets(scopeId, groupIdHex, targets)` | Which are kept here: `{ reference, byteCount }` each, in order. Without a reference nothing is kept, which says nothing about a download |
| `requestAutomaticAttachment(scopeId, groupIdHex, target)` | For what is on the screen. Downloads only what is allowed now, and starts nothing again |
| `requestExplicitAttachment(scopeId, groupIdHex, target)` | For a tap. Joins or starts a download; null when it was cancelled, removed or failed |
| `downloadAttachmentAgain(scopeId, groupIdHex, target)` | For the deliberate retry |
| `controlAttachment(scopeId, reference, control)` | `cancel`, `retry` or `remove`. False when there is nothing to do |
| `attachmentTransferSnapshot(scopeId, groupIdHex, targets)` | The downloads' states, in order |
| `openAttachmentTransfers(scopeId, groupIdHex, targets, channel)` | Follows them, see [subscriptions.md](subscriptions.md). Each update has all of them |
| `attachmentHistoryPage(scopeId, groupIdHex, limit, cursor)` | A chat's attachments, the newest first, 1 to 100 |
| `attachmentHistoryVersion(scopeId, groupIdHex, since)` | What changed since a version |
| `reactionAttachment(scopeId, groupIdHex, reactionMessageIdHex)` | The picture of a reaction with a custom emoji, or null |
| `openAttachmentHandoff(scopeId, groupIdHex, target, handoffId)` | A plaintext copy for something outside the app |
| `attachmentHandoffProgress(scopeId, handoffId)`, `cancelAttachmentHandoff(scopeId, handoffId)` | While the copy is made |
| `releaseAttachmentHandoff(lease)` | Deletes the copy |
| `attachmentDownloadPolicy(scopeId)`, `setAttachmentDownloadPolicy(scopeId, policy)` | The account's limits |
| `mediaAutoDownload(scopeId)`, `setMediaAutoDownload(scopeId, mediaType, level)`, `resetMediaAutoDownload(scopeId)` | What the user lets the app download by itself |
| `setMediaConnectivity(online)` | Whether there is a connection. `ConnectedApp` tells |

What the user asks for (the retry, the tap, controls, copies, limits) brings a suspended runtime back. What only looks does not.

## Bytes

`keptAttachment(backend, place, mediaType)` and `acquireAttachment(…, demand)` answer an address for an `<img>`, `<video>` or
`<audio>`, at the scheme `attachment`. Bytes never cross as JSON. A whole attachment is served up to 64 MiB (413 above); a
request for one range answers at most 1 MiB, and players ask for the next (206, `Content-Range`, 416 beyond the end).

- An address names the scope, the place and the reference. MDK checks for every piece that the message is still there, visible
  and not expired. Whatever is wrong is 404: ask for the asset again.
- The sender says what an attachment is. Only `image/`, `video/` and `audio/` without XML are believed; the rest is
  `application/octet-stream`. Answers are `nosniff`, sandboxed, and in no cache.
- Nothing is shown of an attachment above 512 MiB (`tooLarge`), or above the preview's own limit.
- `attachmentBytes(url, limit)` reads what is at an address, for what has to be looked at before it is shown (GIFs, text
  files). The page may fetch from the scheme: it answers `Access-Control-Allow-Origin`, and the policy has it in `connect-src`.
  What screens do with attachments is in [media.md](media.md).

## Demand

`acquireAttachment(scopeId, groupIdHex, target, demand, previewByteLimit)` asks, and waits until the bytes are kept here
(`media/read/acquire.rs`): `kept` with the reference and the size, or why not. Without a demand it only looks (`notKept`).
`acquireAttachment(backend, place, mediaType, demand)` in `src/backend/attachments.ts` makes the address of it. Stopping to wait
stops no download.

| Demand | When | Failed, cancelled or removed ones |
| --- | --- | --- |
| `automatic` | It is on the screen | stay |
| `explicit` | A tap: `tapDemand(false)` | stay |
| `retry` | A tap on one that shows its failure: `tapDemand(true)` | start again |

Only a load the user asked for shows the retry (`failureOffersRetry`), and one whose download failed or gave up (`failed`,
`retryExhausted`), also when it started by itself (#466). It fails with an `AttachmentReadError`: `unavailable`, `failed`,
`noKey`, `storageBlocked` (no room), `stale` (start again). The core judges each state (`awaitable`, `needs_retry`).

`received` and `total` count encrypted bytes, and start again with another `attempt`.

### No key on this device (#466)

An attachment's key comes from the media secret of the epoch it was sent in (Marmot `features/encrypted-media-v1.md`, "Key
Derivation", at 487afcd). A device linked later was never in that epoch. The device that linked it sends the chat's history
(MDK `client/chat_history.rs`), and with each message the key of each of its attachments, if it still has that epoch's secret;
the new device keeps them, and a download uses one when it has no secret (MDK `client/mod.rs`, `MediaDownloadKey::File`). The
app has nothing to do for this beyond asking for the history (`bringHistory`, which the approval sheet does).

Without a key MDK never starts the download: it puts the job off (`retryScheduled`) for about eight minutes and then fails it,
and says no more than that. Only a started download counts an `attempt`, so the back end sets `keyUnavailable` on a status
that is `retryScheduled` or `failed` with `attempt` 0. The bubble then says "Can't open this photo on this device" on the
blur (`noKey`); a press asks once more (`retry`), as an explicit download also derives what it can. A download that failed for
the network offers "Try again". The two-device test is `pictures_from_before_a_link_open_on_the_new_device_or_say_they_have_no_key`
in `core/crates/domain/src/api/devices_tests.rs`.

## Automatic downloads

MDK allows nothing by itself. `policy.rs` grants and revokes: when the runtime starts, and on every change of the network, of a
preference or of the accounts.

1. MDK takes back what each signed-in account was allowed, in the order of the changes.
2. Each account is granted what its user allows on this connection. A change that a newer one replaced grants nothing. An
   account whose setup is not finished is granted nothing until it is.

`attachmentPermissionChanged` tells the screens to ask again for what they show. What failed is done again when the app's window
gets the focus.

- The defaults are White Noise's: photos and audio everywhere, video and files on Wi-Fi that is not metered. A connection can be
  several things (`wifi`, `mobile`, `metered`); all of them have to allow it. Each account's choice is in
  `media-auto-download.json` in the app's data directory.
- The web view tells only whether there is a connection. A computer's counts as Wi-Fi. A phone's counts as all three at once, so
  nothing is downloaded that the user excluded anywhere. A plugin that knows the kind of network calls
  `AutoDownload::set_networks` and `AttachmentPolicy::changed`.
- Limits that another change superseded, or that are of an account in its setup, are `Runtime`: they are not said to be saved.

## History

- `role: "inlineEmoji"` is a custom emoji's picture: not for a gallery (`galleryEntries`). A page can have nothing for a gallery
  while `hasMore`; `attachmentPreview` reads on, 20 pages at most.
- The versions and cursors are numbers; MDK's own stay in Rust, the last 256 of each. They end with the runtime and the scope.
- Keep the first page's version. `additions`: what is loaded is right. `restartRequired`: drop it, and start from the newest.
  `cursorMismatch`: the cursor is of another chat or an earlier runtime; the same.

## Copies

For a share sheet, the photo library, "open with" or "save as". Show and play from the address instead.

- `{ type: "opened", handoff }` has the lease, name, type and size; the path stays in the back end, and `shareOut` and
  `saveToPhotos` take the lease (#934, #1063). `notHeld`: download it first; `cancelled`. `StorageFull`: no room.
- Cancel only with `cancelAttachmentHandoff`. `handoffId` is a name of its own.
- Always release. It is tried again for about 90 seconds, also while the app is suspended, and need not be waited for:
  `released`, `rejected` (no lease) or `abandoned` (MDK deletes it in the next start). The end of the account's scope releases
  what is left, also when the page is replaced.
- On iOS the copy is unreadable while the phone is locked; one that cannot be protected is not lent (`Io`). MDK lends none on
  Windows (`InvalidMediaReference`).

## Privacy

Names, ids, references, paths and bytes are in no log, and the types have a `Debug` that shows their name only. The addresses of
media servers are never loaded by the web view.

## The fake

Attachments are in the messages: `receiveEvent(groupIdHex, { timeline: { media } })`. Those sent from here are kept; the others
are `notRequested`, and ready a moment after they are asked for. `setAttachment(groupIdHex, target, status)` puts one in any state,
`holdDownloads(true)` keeps downloads under way until `holdDownloads(false)`. All are 48 000 bytes: a picture is a plain colour,
audio a second of silence, and a film has nothing in it. Its connection is Wi-Fi, and nothing until `setMediaConnectivity`.
