# Forwarding messages

One or more messages, with their attachments, go to one or more other chats as new messages of the user's. As White Noise's Mac
app does (`whitenoise-mac/Features/Forwarding/`, `Core/MessageForwarding.swift`), with iOS's limits
(`whitenoise-ios/Conversation/MessageMutationSheets.swift`, `ChatSurfacePresentation.swift`).

| File | What it holds |
| --- | --- |
| `src/features/conversation/forward/rules.ts` | What can be forwarded, to which chats, the limits, the question about missing files |
| `src/features/conversation/forward/model.ts` | The chats offered, what is sent (the plan), sending it |
| `src/features/conversation/forward/ForwardSheet.tsx` | The "Forward To" sheet |
| `core/crates/domain/src/api/forward.rs`, `core/crates/domain/src/conversation/forward/` | `forwardAttachments` |

The message actions ([message-actions.md](message-actions.md)) open it: Forward in a message's menu, after Reply, and "Forward
selected messages" in the selection bar, which ends the selection.

## Rules

- **What forwards.** A chat message (kind 9, a reply too) that was not deleted and that MDK knows, with text or with attachments.
  The pictures of custom emoji in its text are not attachments of its own: they alone make nothing to forward. Not polls, system
  lines, agent events or unsupported events. The menu offers it also where the user cannot write.
- **A selection** forwards when it has at most 30 messages and one of them can be forwarded; it sends those that can, in the
  order of the conversation.
- **Where to.** The chats of the list (not archived, not left), where the user can write: not an invitation, nor a chat that is
  being left, ending, ended or cannot be repaired, nor a chat of two with a blocked person. The open chat is among them, as on
  the Mac. They are searched by name. Five can be chosen at most.
- **What is sent.** Each message is a new message: its text, trimmed, as text; its attachments, with the text as their caption,
  as one message. No quote, no name of who wrote it, no mark that it was forwarded. A reply goes without what it answered.
- **Before anything is sent** every attachment is fetched, downloaded first when it is not kept here. Files that cannot be had
  (rejected, gone, or more than 50 MiB together in one message) are named in "Files unavailable": "Forward Anyway" sends the
  rest, "Cancel" sends nothing. When nothing would be left there is only "OK". A caption whose files are all missing goes as text.
- **Sending.** One chat after the other, each message in order. A chat stops at its first failure; the others go on. Then the
  sheet stays, says "Send failed", and keeps only the chats that failed chosen. Each message to each chat has its own client
  token for as long as the sheet is open, so sending again does not repeat what went. A call that failed but that MDK took (by
  `localSendStatus`) counts as sent. The sheet cannot be closed while it sends; closing it while files are fetched stops that.

## `forwardAttachments`

`forwardAttachments(scopeId, sourceGroupIdHex, attachments, destinationGroupIdHex, caption, clientToken)` answers a
`LocalSendAcceptance` or an `OpenError`.

A reference cannot be copied to another chat: its key is the group's. So Rust reads the bytes this device keeps of each
attachment (`attachment_local_assets`, `read_attachment_asset`) and has MDK upload and send them into the other chat
(`upload_media_with_client_token`, `send: true`), encrypted for it, as one message with `caption` (none when blank).

- `attachments` are 1 to 10 `ForwardedAttachment`s: `target` (an `AttachmentLocalTarget` of the source chat), `fileName`,
  `mediaType`, `dim`, `thumbhash`, as the timeline's reference has them, so the copy is laid out as the original is.
- One that is not kept here, or more than 50 MiB together, is `InvalidMediaReference`, and nothing is sent. The front end has
  them downloaded before (above).
- The same token sends nothing again: MDK refuses it (`Runtime`), and `localSendStatus` answers what that token sent. The
  front end asks it after every failed call, so a forward sent again after a failure does not repeat what went.
- No text, name or key of a message is logged: `ForwardedAttachment`'s `Debug` shows nothing.

Text goes with `sendTextWithClientToken` ([messages.md](messages.md)).

## Tests

- Rust: `core/crates/domain/src/conversation/forward/` (limits, captions, nothing logged) and `core/crates/domain/src/api/forward_tests.rs`, over a real runtime with a
  relay and a media server in the process.
- Front end: `rules.test.ts`, `model.test.ts`, `ForwardSheet.test.tsx` with the fake (`forwardAttachments` in `src/backend/fake/areas/messages.ts`), and
  `tests/browser/forward.spec.ts` at both widths in light and dark (screenshots in `evidence/915/`).
