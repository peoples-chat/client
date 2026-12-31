# Forwarding messages

One or more messages, with their attachments, go to one or more other chats as new messages of the user's. As White Noise's Mac
app does (`whitenoise-mac/Features/Forwarding/`, `Core/MessageForwarding.swift`), with iOS's limits
(`whitenoise-ios/Conversation/MessageMutationSheets.swift`, `ChatSurfacePresentation.swift`).

| File | What it holds |
| --- | --- |
| `src/features/conversation/forward/rules.ts` | What can be forwarded, what the core is given of a message, searching and choosing the chats, the question about missing files |
| `src/features/conversation/forward/model.ts` | The core's commands, the names of missing files |
| `src/features/conversation/forward/ForwardSheet.tsx` | The "Forward To" sheet |
| `core/crates/domain/src/conversation/forward/plan.rs` | What a forward sends, the 30 messages, the tokens, sending it to each chat |
| `core/crates/domain/src/conversation/forward/destinations.rs` | The chats a forward can go to |
| `core/crates/domain/src/conversation/forward/mod.rs` | Sending attachments again into another chat |
| `core/crates/domain/src/api/forward.rs` | `forwardDestinations`, `prepareForward`, `sendForward` |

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

## The commands

- `forwardDestinations(scopeId)` answers the chats a forward can go to, as `PresentedChatRow`s in the order of the list, or an
  `OpenError` for the whole.
- `prepareForward(scopeId, groupIdHex, messages)` takes a `ForwardSource` for each message, as the window shows it: its ids,
  its text, its attachments (`null` for a rejected one) and the places of its custom emoji pictures. It answers a
  `PreparedForward` once every attachment is kept or cannot be had: `forwardId`, the names of the files that cannot be had
  (`null` for one without a name, which the sheet calls "Attachment"), and whether anything is left to send. Nothing is sent.
  The sheet stops waiting when it is closed; the downloads go on.
- `sendForward(scopeId, forwardId, destinations)` sends it to at most five chats and answers a `ForwardResult`: the chats
  that have everything, and those that do not. The account keeps its last eight forwards; an older one, or more than five
  chats, is `InvalidMediaReference`, and the sheet counts every chat as failed.

A reference cannot be copied to another chat: its key is the group's. So the core reads the bytes this device keeps of each
attachment (`attachment_local_assets`, `read_attachment_asset`) and has MDK upload and send them into the other chat
(`upload_media_with_client_token`, `send: true`), encrypted for it, as one message with the text as its caption (none when
blank), the name, type, size and placeholder as the original has them. Text goes as `sendTextWithClientToken` sends it
([messages.md](messages.md)). The same token sends nothing again: MDK refuses it, and the core asks `local_send_status` what
it sent after every failed send. No text, name or key of a message is logged: the `Debug` of the forward's types shows nothing.

## Tests

- Rust: `core/crates/domain/src/conversation/forward/` (the plan, the limits, the tokens, sending to each chat, the chats
  offered, captions, nothing logged) and `core/crates/domain/src/api/forward_tests.rs`, over a real runtime with a relay and a
  media server in the process.
- Front end: `rules.test.ts`, `model.test.ts`, `ForwardSheet.test.tsx` with the fake (`src/backend/fake/areas/forward.ts`), and
  `tests/browser/forward.spec.ts` at both widths in light and dark (screenshots in `evidence/915/`).
