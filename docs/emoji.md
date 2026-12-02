# Emoji and stickers

`src/features/emoji/` has the emoji picker, the composer's tray, the sticker packs and emoji sets, stickers in bubbles and
custom emoji in a received text. It follows White Noise iOS (`Conversation/EmojiPicker.swift`, `StickerViews.swift`,
`Stickers.swift`, `EmojiSetViews.swift`, `EmojiSets.swift`, `CustomEmoji.swift`) and the Mac's `Features/Stickers` and
`Features/EmojiSets`. The commands are in [stickers.md](stickers.md).

## In a conversation

`useEmoji({ scopeId, accountIdHex, groupIdHex, composing })` gives what a conversation puts together, as `useMedia` does:

| Part | Where it goes |
| --- | --- |
| `button` | The composer's `trailing`: opens and closes the tray |
| `tray` | Under the composer while it is open |
| `emojiPicker` | `useActing`'s `emojiPicker`: the "more reactions" button opens it |
| `sticker`, `text` | The bubbles' `parts`. `text` is null for a text without custom emoji, so chain it: `media.text(row) ?? emoji.text(row)` |
| `attachments` | Before the media's: `emoji.attachments(row) ?? media.attachments(row)`, so a custom emoji is not shown again as a picture |
| `layer` | The sticker pack browser |

`openStickers` is for the Stickers of the menu of attachments: the tray, on its stickers; undefined while none can be sent.
`src/features/conversation/Conversation.tsx` puts it together in the app, `tests/browser/emoji/` alone.

## The picker

- The catalog is White Noise's `emoji.json` (`catalog.json`), loaded the first time a picker needs it. Search scores the
  whole name, its start, a part of it, a whole keyword and the start of one (100, 60, 35, 25, 12); every word must match;
  at most 120.
- Recently used: up to 40 on this device (`chat.emoji-picker.recents`), the usual six reactions until something is picked.
- The tray has no search on a phone, as White Noise's composer panel; a desktop has room for it. Its delete key removes the
  character before the caret.
- The reaction picker has search, the emoji sets, and the six quick reactions (`reactions.quick`). Choosing one that is in
  another slot already swaps the two.

## Stickers

- The tray's Stickers tab shows the installed packs as tabs over a grid; a press sends the sticker, as a reply when one is
  being written, and closes the tray. It waits for the first sync before it says there are no stickers.
- In a bubble, a received sticker loads by itself only from an installed pack while pictures are downloaded by themselves
  now: the user's level for images on the connection (`mediaAutoDownloadsNow(scopeId, "image")`, read again on
  `attachmentPermissionChanged`); otherwise on a tap. The user's own always. A picture that failed stays failed until a tap,
  so scrolling never asks its server again. 96 pictures are kept per scope.
- The pack browser: add by link (2 KiB at most), the installed packs (with remove), Discover with search (250 ms after
  typing). The relays are read once per scope, or again by "Try Again". A failure keeps what is known; Discover says the
  relays could not be reached only when nothing is.
- A pack: count, author, description, its stickers, Add or Remove, and Share when the back end can make a link.

## Emoji sets

- Browsing is text only. A set's pictures are fetched when it is opened (and the hosts they come from are named), and all
  of them when it is installed. Installed emoji are read here, never from the host.
- Installing shows how far it is (every 200 ms) and can be cancelled; a cancel is no error. Emoji that could not be used
  are said afterwards. A set whose version changed is shown again as it is now.
- A search for a whole `npub` or hex key reads that author's sets from the relays.

## Custom emoji

A received text's `emoji` tags name pictures the message carries: the attachment whose locator is the tag's address. The
first tag for a shortcode counts. `:shortcode:` is drawn as that picture once it is here, and stays text until then or when
the message has none. Such a text is drawn without Markdown.

## Left out

- Sending custom emoji in text and reactions: the back end has no upload without sending, tagged media send or reaction with
  media yet. So the pickers do not offer installed emoji, and a reaction that is a custom emoji shows its shortcode.
- White Noise's default packs and its built-in emoji: they are White Noise's artwork.
