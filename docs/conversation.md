# Conversation windows

`core/crates/domain/src/conversation/` has what a conversation shows and the differences between two states of a window;
`core/crates/domain/src/api/conversation.rs` the commands. They are a layer over `marmot-app`'s conversation windows: MDK selects
the messages, their order, the title, who people are and what the account may do. MDK's own description of the windows is
`crates/marmot-uniffi/CONVERSATION-WINDOW.md`.

| File | What it holds |
| --- | --- |
| `conversation/window.rs` | `ConversationWindowUpdate`, `ConversationDiff`, which makes it, and what a window has beside its messages |
| `conversation/timeline.rs` | One message, named as MarmotKit's `TimelineMessageRecordFfi` |
| `conversation/cache.rs` | The converted messages of a window |
| `conversation/markdown.rs`, and `markdown.rs` of the crate `pc-rules` (`core/crates/rules/src/`) | The parsed text of a message: which messages have it, and the parsing with its bounds |
| `conversation/media.rs` | The attachments a message names |
| `src/backend/conversation.ts` | `applyConversationUpdate`: puts the differences together |

## Commands

| Command | What it does |
| --- | --- |
| `openConversationWindow(scopeId, groupIdHex, target, initialRows, timeoutMs, channel)` | A live window of 1 to 200 messages, or null for 50 |
| `pageConversationWindow(subId, revision, direction, count, timeoutMs)` | 1 to 200 more messages, `older` or `newer`. The window keeps 200 |
| `setConversationWindowAnchor(subId, revision, messageIdHex, timeoutMs)` | The message the user looks at |
| `returnConversationWindowToLatest(subId, revision, timeoutMs)` | Follows new messages again. The window keeps its size |
| `jumpConversationWindowToMessage(subId, revision, messageIdHex, timeoutMs)` | Moves to a message |

`target` is `{ type: "automatic" }` (the first unread message of an accepted conversation, or the latest), `{ type: "latest" }`
or `{ type: "message", messageIdHex }`. Nothing here marks a message as read. There are no events.

`timeoutMs` 0 is 30 seconds. Opening fails with an `OpenError` (see [subscriptions.md](subscriptions.md)), the others with a
`CommandError`:

| Error | When | Then |
| --- | --- | --- |
| `ConversationWindowInvalidLimit` | Not 1 to 200 | |
| `ConversationWindowInvalidTarget` | A blank message id. A malformed one is `InvalidHex` | |
| `ConversationWindowMessageNotRetained` | The message is not kept any more | The window stays as it is; open `latest` instead |
| `ConversationWindowAnchorOutside` | The message is not in the window | Jump, if that is meant |
| `ConversationWindowStale` | A command moved the window, or the anchor's message left it | Try again with the revision that is shown |
| `ConversationWindowWrongGeneration` | The revision is of another window | Drop it |
| `ConversationWindowTimedOut`, `ConversationWindowNotReady` | It may still happen | Wait for the next update; do not repeat it |
| `ConversationWindowClosed` | The window ended or was closed | Open again |

## Windows

The snapshot and each update are a `ConversationWindowUpdate`. `order` has the ids of all messages, oldest first; `upserts`
the messages that are new or changed and `removed` those that left; `identityUpserts` and `identitiesRemoved` the same for
the people. The snapshot has all of them. The rest is sent whole each time.

- A command takes the `revision` that is shown, and answers with the one that has its result; the messages come over the
  channel. Updates in the background leave a revision usable.
- The first state is what this device has stored. `header.epoch` is null then: show the messages, offer nothing, and show no
  warning because of `lifecycle`. The update with the group's live state follows by itself.
- `anchor` is the message the window is around and how it was chosen. One that was opened or jumped to is `retained` from the
  next update on. When it disappears, the next one is taken (`recoveredNext`), or the one before (`recoveredPrevious`).
- A full window does not move by paging: say first which message is visible.
- A read that failed is a `failed` message and the window goes on. When it ends, open it again: at the message the user
  looked at, or at `latest`.
- Every id in a message's `references` has an identity in the window. An absent one is unknown; do not look it up.
- Reactions are in `references.reactions`: some kinds, with some of the people. `count` and `viewerReacted` are of all.
- A message's `tags` are only those of custom events, and the `emoji` tags of chat messages.
- `groupSystem` is there only for a change that MDK recorded itself.
- A message is converted again only when something a window shows of it changed, and its text parsed only when the text did.

## Markdown

`contentTokens` is the parsed text of kind 9 and thread messages, at most 65,519 bytes of it (`truncated` says when there was
more) and 128 levels deep. Links and images keep their destination and have a `classification`: decide by it before opening a
link, and never load an image. A timestamp's `unixSeconds` is text, since it can be any 64-bit number.

## Drafts

`draft` is the draft of the conversation, without the bytes of its attachments. `draft.revision` is text that names MDK's
revision, which stays in Rust. The commands that take it are in [messages.md](messages.md).

## Privacy

Everything here holds message text, names or ids: every type that does has a `Debug` that shows its name only, and nothing is
logged. An attachment's `locators` say where its encrypted bytes are; the web view never loads them.

## The fake

Every chat of the fake's chat list has messages, "Weekend trip" 260 to page through, and "Book club" unread ones, Markdown, a
reply and reactions. `receiveMessage(groupIdHex, text)`, `removeMessage(groupIdHex, messageIdHex)` and
`setUnread(groupIdHex, count)` change a conversation of the active account, and the open windows follow; the chat list does
not. The fake does not parse Markdown and does not wait, so that its windows never time out unless a test says so with `fail`.
