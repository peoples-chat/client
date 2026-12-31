# Sends, drafts and read state

`core/crates/domain/src/api/messages.rs` has the commands, `core/crates/domain/src/conversation/messages/` what they take and answer. They are a layer
over `marmot-app`: MDK stores a message before it publishes it, keeps the drafts encrypted, and decides what is unread.

| File | What it holds |
| --- | --- |
| `messages/send.rs` | What a send answers, its status, and what discarding one did |
| `messages/draft.rs` | `DraftRevisions`: the numbers of MDK's draft revisions; what a save does with attachments |
| `messages/order.rs` | `SendOrder`: an account's sends to a group in seconds that follow each other |
| `conversation/window.rs` | `SelectedMessageDraft`, a draft as windows and commands show it |
| `conversation/composer/` | Each chat's composer: what is written, its draft, who can be mentioned, and its sends |

## Commands

They take the scope's id, so one that comes after a switch of accounts fails with `scopeClosed`. They fail with an `OpenError`
(see [subscriptions.md](subscriptions.md)). A bad group or message id is `InvalidHex`, also a blank message id. There are no
events: what a command changes comes over the open windows.

| Command | What it does |
| --- | --- |
| `sendTextWithClientToken(scopeId, groupIdHex, text, tags, clientToken)` | Sends text: `{ clientToken, messageIdHex }` |
| `editLocalMessageWithClientToken(scopeId, groupIdHex, originalClientToken, content, tags, editClientToken)` | Edits a text or reply that was sent with a token, also before it is published. Needs text |
| `localSendStatus(scopeId, groupIdHex, clientToken)` | `queued`, `engineOwned`, `completed` with its summary, `rejected`, or null for an unknown token |
| `discardFailedSend(scopeId, groupIdHex, messageIdHex)` | Removes a failed send here: `discarded`, `stillSending` or `notFailedSend` |
| `retryFailedSend(scopeId, groupIdHex, messageIdHex)` | Tries a send relays refused again: `delivered`, `failed { error }`, `gone`, or `unchanged` when it is tried already or did not fail |
| `selectedMessageDraft(scopeId, groupIdHex)` | The draft with its revision. Unknown chat: `UnknownGroup` |
| `saveMessageDraftInputsIfRevision(scopeId, revision, content, replyToMessageIdHex, mediaAttachments)` | Saves the draft and answers with the new revision |
| `clearMessageDraftIfRevision(scopeId, revision)` | Removes the draft |
| `openComposer(scopeId, groupIdHex, channel)` | Follows the chat's composer (below) |
| `editComposer(scopeId, groupIdHex, sequence, edit)` | A change the page made: the text, a person picked, the message to answer |
| `sendComposer(scopeId, groupIdHex, sequence)` | Sends what is written, with the draft's attachments when it has some: true, or false when nothing was sent |
| `sendPreparedText(scopeId, groupIdHex, sequence, text)` | Sends a text another feature made, as an answer to the message being answered |
| `resolveComposerConflict(scopeId, groupIdHex, keepsOwn)` | Ends a conflict: what is written is saved over the other draft, or that one is shown |
| `flushComposer(scopeId, groupIdHex)` | Saves what is written now |
| `beginDraftChange(scopeId, groupIdHex)`, `endDraftChange(scopeId, groupIdHex, lease)` | A change of the draft's attachments: the draft, with what is written saved, and nothing else changes it until the end |
| `markSeen(scopeId, groupIdHex, messageIdsHex)` | The messages of a chat on the screen, none when the app is not in front. The core marks the newest of them read |
| `markTimelineMessageRead(scopeId, groupIdHex, messageIdHex)` | A message and all before it were seen: the chat's row, or null |

The first two, `discardFailedSend` and `retryFailedSend` are what the user asks for, and bring a suspended runtime back. The others fail with
`runtimeUnavailable` then: saving what is typed and marking what is seen can wait until the runtime runs, as on iOS.

## Sends

The composer sends a text, an answer and what another feature made (a place, a person) through the account's outbox:
`sendOutgoingText` in [uploads.md](uploads.md#sending-behind-the-screen-1080). The outbox admits it with MDK's
`submit_tagged_text` or `submit_tagged_reply`, so what follows holds for it too.

- A command answers once the message is stored on this device. It is in the conversation by then, with `clientToken`, so a
  screen can match it to the row it showed first. MDK publishes it by itself, also after a restart.
- A token is 1 to 128 bytes of UTF-8 and new for each message. The same call with the same token answers as the first time
  and sends nothing: use it after an answer that was lost. The same token with something else is `Runtime`.
- In the conversation, `sourceMessageIdHex` null means not published yet. `invalidationStatus` `local_publish_failed` says
  that it failed. Ask the row, not `localSendStatus`, which says only how far it got:

  | How it failed | Status | The same call with the same token |
  | --- | --- | --- |
  | Relays refused it | `engineOwned`, and it stays so | Answers as the first time, sends nothing |
  | Before MDK's engine had it | `rejected` | `Runtime`, sends nothing |

- Trying again takes a new token; discard the failed one. Do not delete it: that would tell the group of a message nobody
  received. Discarding removes the token too: its status is null then, and the same call would be a new send.
- `retryFailedSend` (`conversation/messages/retry.rs`) is White Noise's Retry: up to six times, 2.5 s apart, MDK's
  `retry_group_convergence`, until an attempt publishes something or the row says sent. An attempt that timed out may have
  done it, so the row is read again; a group this device must be let into again is tried once. Meanwhile the open windows
  show the row as `sending`, with no `retry` and the owner's delete; once delivered, as `sent` until MDK's row says so.
  MDK 0.24's convergence publishes what the group owes, not a message relays refused, so such a message stays failed
  (`api/messages_tests.rs`).
- `stillSending` from a discard: the engine may still publish it. The row stays; let the user try again in a moment.
- `completionUnknown` in a summary: a relay may have the message. Show it as unresolved and do not send it again.
- MDK makes the `p` tags of the people in the text (`@npub1…`, `nostr:npub1…`, `nostr:nprofile1…`), and a reply's `e` and
  `q`. `tags` are for others, such as NIP-30 `emoji`: at most 64, of 16 KiB together, with a name, and no `imeta`. An edit
  refuses `e` in them. All of this is `Runtime`; nothing was sent.
- MDK does not refuse a send in a chat whose invitation is not accepted. Ask the window's `capabilities.canSend` first.
- A message's time is a whole second, which MDK takes from the clock when it admits the message, and MDK orders the
  messages of one second by their event id, which is chance. So an account's sends to a group never share a second
  (`messages/order.rs`): a send in the second of the one before waits for the next second, up to a second, before MDK gets
  it. Then they are in the order they were sent in, in every member's timeline, the chat list's preview and the unread
  count. Texts, replies and drafts, with or without attachments, also wait until the send before was admitted. Stickers and
  polls answer only once they were published, so the next send waits only for the second after the one they started in. A
  send also waits for the second after the newest message this device has in the group, someone else's too, so that an
  answer written in the second its message came in is not put above it (#1037); a newest message whose second is still to
  come on this clock (its sender's clock is ahead) is not waited for. Others' messages of one second stay in MDK's order.
  MDK would refuse the same text in the same second as the same event; this makes that impossible too.
- `GroupRemoved`, `GroupDisbanding` and `UserBlocked`: nothing was sent. `GroupSendQueueFull`: let the user try again.

## The composer

The core keeps one composer for each chat the account's scope opened (`conversation/composer/`, translated from White
Noise's `ComposerModel` and `ConversationDraftStore`). It outlives the screen: opened again, it is the same one, and reads
its draft and its members again.

- The page keeps the field's text, for each keystroke, and tells each change with `editComposer` and a sequence that grows
  with each change of the page. One older than a change the composer has is not taken. A Send carries the next sequence too.
  The composer's state says the last sequence it has: the page shows its text and its answer once that is the page's last,
  and so takes what the composer set itself (a draft read, a person picked, a Send, a text given back) and nothing from
  before a Send.
- The draft is saved 250 ms after the last change, and cleared when nothing is written. Until it was read, nothing is saved
  and nothing sent: what was saved would be lost. A draft that cannot be read while the runtime does not run is read again
  after 250, 500, 1000 and 2000 ms, and when it runs again; otherwise `draft` is `failed` with `loadError`, and the chat
  shown again reads it again. What was typed meanwhile stays.
- A draft that changed elsewhere is `conflicted`; nothing is saved until the user chooses.
- The text says the names of who is mentioned; the draft and what is sent say `@npub1…`. A name becomes a mention when it was
  picked (`mention`), or when one member has it. `members` are the chat's members but the account, by the names the account
  gave them, else their own, else a short key. `overage` counts the text as it is sent.
- Send hands the text to the outbox, or the draft's attachments with it (`sendDraftMedia`), and empties the composer at once.
  `MessageTooLong` changes nothing. Otherwise what the outbox refused is in the composer again if nothing was written since.

An answer in a thread and an edit have a composer of their own, which MDK keeps no draft of (`openTextComposer`,
`conversation/composer/text.rs`). It has the chat composer's members, and takes changes as that one does; it ends with its
subscription.

- An answer goes to the message the composer answers (`reply`). Send empties it at once; what MDK refused is in it again if
  nothing was written since.
- An edit opens with its message's text as the field shows it (`original`), and `missing` when the message is not the
  account's to edit. It can be sent once its text, as it is sent, is another one (`canSend`). It keeps its text while it is
  sent, takes no change meanwhile, and answers once MDK took it. A message that may not be published yet is edited by its
  token.

## Drafts

A revision is text that names MDK's own, which stays in Rust until the account's scope ends. The same revision has the same
number in every window and answer; the numbers have no order. A save or a clear with another revision than the current one
is `MessageDraftRevisionConflict` and changes nothing: read the draft again. An empty draft has a revision too, and it is
another one after each clear.

- Save with the revision of the last answer, not with what a window showed later: White Noise iOS does not let live data move
  the revision behind an unchanged composer.
- A composer that becomes empty clears the draft.
- A send does not clear the draft: the composer, emptied by Send, saves the empty draft as it saves any change. A media
  message takes its attachments from the draft, which lets go of them.
- `mediaAttachments` names attachments the draft has: `retained` puts them first in that order, `removed` deletes them. One it
  does not name stays. Attachments are added by the media commands, and `sendDraftMedia` sends them
  ([uploads.md](uploads.md)).

## Read state

`markTimelineMessageRead` never goes back, and a message that is gone changes nothing. The account's own messages count too. It
also clears the user's own unread mark. Opening or paging a window marks nothing; `initializeChatReadState`
([chats.md](chats.md)) sets where a new chat starts. Call it for what is really visible, and not for each row: one mark
covers all before it.

A conversation does not call it: it says with `markSeen` what is on the screen, at every change, and the core marks
(`conversation/read_marker.rs`). Only the rows of an open window of the chat count, and of them the newest in MDK's order
that is a text, a poll or a line of the group, is not deleted and was delivered; an own message is marked once it is, though
nothing on the screen moved. One mark is made 100 ms after the scrolling stops, and only when it is after what was read, also
on another device. When what was read is not among the loaded rows, nothing before the first unread one is marked. A mark
that fails is tried five times; while the runtime does not run it waits for it. A mark that is due is made also when the app
went to the background or the window closed since; what is seen after the window closed is not marked.

## Privacy

Text, tags, tokens and ids are in no log, and the types have a `Debug` that shows their name only. `details` of an error are
never shown.

## The fake

The fake keeps these rules, without parsing Markdown: it knows the mentions of `fakePeople`. A send is published as soon as
timers run. `failNextSend()` makes relays refuse the next one, `failNextSend("rejected")` makes it fail before the engine has
it. `holdDiscards(true)` makes discards answer `stillSending`. `deliverNextRetry()` makes the next retry publish its
message, as relays that take it again would; `holdRetries(true)` makes the attempts wait. `markSeen` marks with `markTimelineMessageRead`, plainly: a mark that
fails is not tried again until the screen changes, and an own message is not marked when it is delivered. "Ben" has the draft its row shows. The chat list does not follow what
happens here.
