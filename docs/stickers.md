# Sticker packs and emoji sets

`core/crates/domain/src/api/stickers.rs` and `emoji.rs` have the commands, `core/crates/domain/src/conversation/stickers/` and `emoji/` what they take and
answer. `marmot-app` reads, checks and stores packs and sets, each account's own. They take the scope's id and fail with an
`OpenError`, as those in [messages.md](messages.md). There are no events.

## Sticker packs

| Command | What it does |
| --- | --- |
| `stickerPacks(scopeId, installedOnly, search, limit)` | The packs this device knows; 50 when `limit` is null |
| `stickerPack(scopeId, input)` | One of them, or null |
| `stickerPackShareLink(scopeId, coordinate)` | A link to a pack |
| `fetchStickerAsset(scopeId, stickerRef)` | Fetches and checks a sticker's picture. Also for a received one whose pack is unknown |
| `syncStickerPacks(scopeId)` | Reads the latest packs and the installed ones, and publishes what is owed |
| `fetchStickerPack(scopeId, input)` | Reads a pack from relays |
| `installStickerPack(scopeId, input)`, `uninstallStickerPack(scopeId, input)` | At most 100. Without a connection they are owed: `pendingOperations` |
| `sendSticker(scopeId, groupIdHex, stickerRef, messageTags)` | Sends a sticker of a pack this device knows, else `StickerNotFound` |

`input` is a coordinate (`30031:<author>:<name>`), an `naddr` or a link, else `InvalidSticker`. What is installed is a public
list of the account. Relays and hosts that fail are `StickerNetwork`. `messageTags` are others, such as a reply's `e`; `imeta` and
`sticker` are `Runtime`.

## Emoji sets

| Command | What it does |
| --- | --- |
| `emojiSets(scopeId, installedOnly, search, limit)`, `emojiSet(scopeId, coordinate)` | The sets this device knows |
| `installedCustomEmoji(scopeId)` | Every installed emoji, for a picker |
| `readInstalledCustomEmoji(scopeId, coordinate, shortcode)` | Its stored picture. Never the network |
| `syncEmojiSets(scopeId, search)` | Reads the 60 latest sets, or those of the author `search` names |
| `fetchEmojiSet(scopeId, input)`, `userEmojiList(scopeId)` | Reads a set, or the sets the account's own list names |
| `fetchEmojiSetAsset(scopeId, coordinate, expectedEventIdHex, shortcode)`, `fetchEmojiSetCover(scopeId, coordinate, expectedEventIdHex)` | A picture to look at. Nothing is stored |
| `installEmojiSet(scopeId, installId, coordinate, expectedEventIdHex)` | Downloads and stores every emoji |
| `emojiSetInstallProgress(scopeId, installId)`, `cancelEmojiSetInstall(scopeId, installId)` | How far it is, or null; and cancelling it |
| `uninstallEmojiSet(scopeId, coordinate)` | Removes it. Whether it was installed |

- **Pictures tell their hosts the user's address.** Reading sets loads none. Call the two fetches only after the user opened
  the set, and the install only after they asked for it. Say before that which hosts the `url`s have.
- `expectedEventIdHex` is the `eventIdHex` of the version the user was shown. When another one is known, it is
  `EmojiSetChanged` before anything is loaded: show the set again.
- `installId` is a name of the install's own. Ask for its progress while it runs. A cancelled install is
  `EmojiSetInstallCancelled` and changes nothing; it is also cancelled when the account's scope ends or the runtime closes.
- An emoji that cannot be used is in `skipped` with its reason, and the others are installed. `EmojiSetLimit`: at most 50 sets,
  32 MiB each and 128 MiB together. `EmojiImageTooLarge` and `EmojiImageUnsupported` are of one picture.
- `updateAvailable`: install again to take the new version. `shortcodeCollision`: the screen decides between two sets.

## Pictures

A `pictureId` is the hash of a picture that MDK fetched and checked. `backend.stickerUrl(scopeId, pictureId)` is its address, at the
scheme `sticker`; bytes never cross as JSON. Rust keeps 48 MiB of them for the scope: when a picture does not load, fetch it again.
The `url`s of stickers and emoji are never loaded by the web view.

## Privacy

Packs, sets and addresses are in no log, and the types have a `Debug` that shows their name only.

## The fake

Two packs, of which "Everyday cats" is installed, and two sets, which share a shortcode; "Blobs" has a cover and a skipped emoji.
It does not read an `naddr`. `holdInstalls(true)` keeps installs under way until `holdInstalls(false)`.
