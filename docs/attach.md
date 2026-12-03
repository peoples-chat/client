# Attachments in the composer

`src/features/conversation/attach/` is how files get into a message: the composer's +, the tray above the text, paste, drop,
and what the tray shows while the files are added and sent. The commands under it are in [uploads.md](uploads.md).

| File | What it holds |
| --- | --- |
| `options.ts` | What + offers and in which order, as White Noise's `ComposerAttachmentOption` |
| `admission.ts` | What is refused before a file is read: count, size, nothing in it, too much together |
| `model.ts` | One conversation's attachments: adding, refusing, removing, sending. One per composer |
| `rejection.ts` | The sentences of a refusal |
| `preview.ts` | A picture's tile, read from MDK's draft |
| `AttachButton.tsx` | + : a sheet of options on a phone, a menu on a desktop, a note where media cannot be sent |
| `Tray.tsx` | The tiles: picture, video, sound, file; on their way in; refused; uploading; failed |
| `useAttachments.tsx` | All of it for a conversation's screen |

## Using it

```tsx
const composing = useComposer({ open, scopeId, accountIdHex, groupIdHex });
const attachments = useAttachments({ composing, scopeId, groupIdHex, handlers: { poll: openPoll, stickers: openStickers } });
<div className="attach-drop-target" {...attachments.dropTarget}>
  <Timeline … />
  <Composer composing={composing} leading={attachments.button} attachments={attachments.composer} />
  {attachments.dropOverlay}
</div>
```

`handlers` are the options other features open (GIFs, stickers, custom emoji, location, contact, poll); one that is not given is
not offered, as White Noise leaves out an option with nothing behind it. Camera and Photos and Videos are offered where the
screen is touched (`phone`), Files always.

## Rules

- The order is iOS's: Camera, Photos and Videos, Files, GIFs, Stickers, Custom Emoji, Location, Contact, Poll.
- Where the conversation cannot take media (`mediaEnabled` false), + says "Media is not available in this group" instead.
- Files go into MDK's draft one after the other, in the order they came; what is typed is saved first. A tile shows each until it
  is there; its × cancels it. Send waits until all are in.
- Refused before reading, with the Mac's sentences: more than 10 in a message, an empty file, a picture above 50 MiB, anything
  else above 512 MiB, and together more than MDK's 900 MiB (a picture counts as the 10 MiB it can become). Files from the web
  view come as bytes, so here anything above 50 MiB is too large. What the back end refuses has White Noise's sentence too.
- A refused file stays in the tray, in red, until it is dismissed, files are added again, or the message is sent.
- A pasted file is attached and the text field gets nothing; text is pasted as text. A picture pasted as such is a "Pasted image".
- Files dropped anywhere on the conversation are attached; while they are over it, it says so.
- Send uploads the draft's attachments and sends them with its text and reply. Meanwhile each tile shows that it is uploading, the
  text cannot be changed, and nothing can be removed. Sent, the composer is empty. Failed, everything stays and each tile offers
  "Retry upload"; refused, the toast says why. A send that failed but that MDK admitted all the same counts as sent.
- While a message is edited there are no attachments.

## Contact (#1007)

`src/features/conversation/contact/` shares a person, as White Noise Android's "Share user" does (`UserShare.kt`,
`ConversationScreen.kt`): Contact opens the people picker (oneself left out; several can be chosen; a pasted key or address
chooses itself); Send sends each person as a message of their own whose whole text is `nostr:<npub>`, with no tags. A message
that is exactly one such reference (`npub1…` or `nostr:npub1…`, nothing else) is drawn as a card: photo, name, "Contact" and
Message. The card opens the person's profile; Message goes to a chat with them as New chat does. Other apps show the text as a
link to the person. A chat's details have "Share contact" (5.3.29): the person's code and link (`marmot://profile/<npub>`).
Tests: `contact/rules.test.ts`, `contact/contact.test.tsx`, `chats/details/ChatDetails.test.tsx` and
`tests/browser/contact-share.spec.ts` (screenshots in `evidence/1007/`).

## Tests

`rules.test.ts` and `model.test.ts` need no screen; `tests/browser/attach.spec.ts` runs `tests/browser/attach/` at both widths,
light and dark, and saves its screenshots to `evidence/236/`.
