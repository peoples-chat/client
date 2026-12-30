# The space attachments take

`core/crates/domain/src/api/storage.rs` has the commands, `core/crates/domain/src/media/storage/` their types. Every command takes the scope's id
and fails with an `OpenError`.

| Command | What it does |
| --- | --- |
| `attachmentStorageUsage(scopeId)` | Bytes of attachments, drafts, pictures and the database, and the move of old attachments into files |
| `attachmentStorageByChat(scopeId, limit, cursor)` | Chats, the largest first |
| `largestRetainedAttachments(scopeId, groupIdHex, limit, cursor)` | Attachments, the largest first, of all chats or one |
| `removeChatAttachments(scopeId, groupIdHex)` | Removes a chat's; answers with how many |
| `removeAttachmentsOlderThan(scopeId, receivedBefore, groupIdHex)` | Removes those received before a time, in Unix seconds |
| `attachmentKeepMedia(scopeId)`, `setAttachmentKeepMedia(scopeId, keep)` | How long they stay: `forever`, `oneYear`, `sixMonths` or `thirtyDays`. Setting it removes older ones at once |
| `attachmentRemovals(scopeId, cursor, limit)` | What went, for whatever keeps pictures made from attachments |

- Limits are 1 to 256. Others are refused (`Runtime`).
- `nextCursor` is there when a page was full, so the last page can be empty. Pass it back as it is. MDK's cursors are objects
  without fields; ours are the row they stand for, so nothing is kept in Rust between two calls.
- What was removed can be downloaded again. After a removal, or one that failed on the way, start the listings over.
- With `resetRequired`, go through the whole cache before keeping `nextCursor`.
- Sizes are numbers: no device holds the 2^53 bytes from which JavaScript would round them.

Removing a single attachment goes through the attachment itself (the media areas), and clearing pictures is
`clearAvatarCache` ([people.md](people.md)). In tests: `setRetainedAttachments` and `setStorageUsage` of the fake
(`src/backend/fake/storage.ts`).
