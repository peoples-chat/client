# Edits, deletions, reactions, polls and disappearing messages

`core/crates/domain/src/api/mutations.rs` and `polls.rs` have the commands, `core/crates/domain/src/conversation/mutations/` and `polls/` what they take and
answer. They are a layer over `marmot-app`, which checks, sends and stores everything.

## Commands

They take the scope's id and fail with an `OpenError`, as those in [messages.md](messages.md). A bad group or message id is
`InvalidHex`. What they change comes over the open windows.

| Command | What it does |
| --- | --- |
| `editMessage(scopeId, groupIdHex, targetMessageIdHex, content)` | Replaces the text of an own message. `InvalidEditTarget` when it is none, is gone or did not reach the group. One whose send failed (`local_publish_failed`) can be edited |
| `deleteMessage(scopeId, groupIdHex, targetMessageIdHex)` | Marks a message as deleted for the group: an own one, or anybody's chat message for an admin. Otherwise `Runtime` (see below) |
| `reactToMessage(scopeId, groupIdHex, targetMessageIdHex, emoji)` | Adds a reaction of 1 to 64 characters. `null`, and nothing is sent, while the same one or a taking back is on its way |
| `unreactFromMessage(scopeId, groupIdHex, targetMessageIdHex)` | Takes all own reactions back. `null`, and nothing is sent, while a reaction to the message is on its way |
| `unreactFromMessageMatching(…, emoji)` | Takes those with this emoji back |
| `retryGroupConvergence(scopeId, groupIdHex)` | Publishes what is pending, without a new message |
| `createPoll(scopeId, groupIdHex, question, options, pollType, endsAt, messageTags)` | Asks a group |
| `castPollVote(scopeId, groupIdHex, pollEventIdHex, optionIds)` | Votes, or replaces the vote |
| `voteInPoll(scopeId, groupIdHex, pollEventIdHex, optionId)` | A press on an option: votes with it, or takes it in or out of the vote. Nothing where it changes nothing |
| `updateMessageRetention(scopeId, groupIdHex, disappearingMessageSecs)` | Sets the group's timer; 0 is off. A change of the group, so only an admin can |
| `messageReactions(scopeId, groupIdHex, messageIdHex)` | Everybody who reacted |
| `openReactionDetails(scopeId, groupIdHex, messageIdHex, channel)` | Everybody who reacted, by emoji, kept current: a subscription |
| `messageEditHistory(scopeId, groupIdHex, targetMessageIdHex, beforeEditedAt, beforeMessageIdHex, limit)` | 1 to 100 accepted versions, without the first text |
| `pollVotes(scopeId, groupIdHex, pollEventIdHex, afterVotedAt, afterVoterAccountIdHex, limit)` | Who voted for what, 1 to 100 votes |
| `openPollVotes(scopeId, groupIdHex, pollEventIdHex, channel)` | Who voted for what, by option, kept current: a subscription |
| `morePollVotes(subId)` | The next page of an open `openPollVotes`, or the read that failed, again |
| `timelineMessages(scopeId, query)` | Messages that were searched for, or a page of them |
| `timelineMessage(scopeId, groupIdHex, messageIdHex)` | One message by its id, or null |
| `secureDeleteExpired(scopeId, groupIdHex)` | Wipes what expired in a group |
| `sweepExpiredRetention(scopeId)` | The same in all groups, except what is unread or only just expired |

The first nine are what the user asks for, and bring a suspended runtime back. The others fail with `runtimeUnavailable` then.

- The first nine answer with a `SendSummary` once MDK accepted the event: `messageIds` has its id. A message that has a token and
  may not be published yet is edited with `editLocalMessageWithClientToken`.
- Who deletes what: a group's admin removes any available chat message (kind 9), and its `deletionSource` is `"admin"`, for the
  admin's own ones too. Everything else is deleted by who wrote it, as `"author"`. Somebody else's message that is neither is
  refused before anything is sent: `Runtime`, whose details are "invalid app message payload: an available chat message and
  group admin authority are required to remove another account's content".
- A failed send (`local_publish_failed`) is discarded, not deleted: nobody has it.
- An edit, a deletion for everyone, a reaction and a taking back show in the chat's windows from when they are asked for
  until MDK's rows have them, or a newer edit; a refusal takes back only what it changed, so others that came since stay
  (`conversation/mutations/pending.rs`). A deletion that shows so has no `deletionSource` of MDK's yet: `"unknown"`. An edit
  says "Edited" without a version yet: `editCount` 0. An edit of a message with a token goes by MDK's row only.
- `ReactionNotFound`: this device knows no such reaction. Look at the message again; other devices may not have caught up.
  After `unreactFromMessage` the windows show the account's reactions as `messageReactions` has them.
- Each reaction in a window says what a press on it does (`press`, `conversation/mutations/press.rs`): `removeAll` when it is
  the account's only reaction to the message, `add` when it is another's and one emoji (`pc_rules::emoji`), else `details`.
- `conversation`'s `references.reactions` has some of the people; `messageReactions` has all, one for each person and emoji.
  It is empty for a message that is deleted, hidden, gone or did not reach the group. Read it again when the message changes.
- `openReactionDetails` groups them by emoji, most first, the account last in each group, with the account's reactions
  on their way (`conversation/mutations/reactors.rs`). It is read again when MDK says the chat changed, when the account's
  reactions on their way change, and when the runtime runs again: `loading`, then `empty` or `details`. A read that fails
  is `failed`, or `details` with `refreshFailed` when there were groups. Opened again, it is read again.
- `openPollVotes` reads 50 votes at a time, one read at a time, and every option with who chose it, those the account
  blocked marked (`conversation/polls/votes.rs`). When MDK says the chat changed, or the runtime runs again, it reads from
  the start as many as there were, up to 20 pages. `poll` is null until it was read; `gone` once it was deleted. A read
  that fails keeps what there was, with `failed`; `morePollVotes` then reads it again. The block list is read with each
  read.
- Cursors have two fields, which come together from the version, vote or message at the page's edge. Half a cursor and a
  limit out of range are `Runtime`.
- `timelineMessages` is for search and lists. Conversations open a window. Its pages have no `groupSystem`: only a window
  vouches for it. Nor what the account does not see: a message deleted for it (`hideMessage`), or of somebody it blocked. A
  page can be empty while there is more: the next one is before its `oldest`. `timelineMessage` reads one message the same
  way, for the viewer's Forward and Delete when it is not in the window; null when it is gone or not seen.

## Polls

2 to 10 options, whose ids are `"0"` to `"9"`. `endsAt` is in the future and at most 30 days ahead. `messageTags` are others,
such as a reply's `e`: at most 32 with the poll's own (`option`, `polltype`, `endsAt`, `response`), which they cannot be. A vote
has at least one option, and one only in a `singleChoice` poll. The app cannot take a vote back (MDK can since v0.20.0; not offered yet). All of this is `Runtime`
when it is wrong. A poll's tally is on its message; `pollVotes` has blocked people too, since the tally counts them.

`voteInPoll` is what the screen asks (`conversation/polls/choice.rs`): in a `singleChoice` poll the option, in a
`multipleChoice` one the vote with the option taken in or out, from the newest vote on its way or else what MDK counted, in
the poll's order. Nothing is sent when that is the vote already, or none, or the message is no poll the account can vote
in (`actions.vote`). The vote is the row's `pendingSelection` from then until MDK's row counts it, as an edit is laid over
the rows (`conversation/mutations/pending.rs`); a vote that is refused goes, and the newest of the others is shown. A
closed poll shows none.

## Disappearing messages

While the app runs, `mutations/sweep.rs` sweeps every signed-in account at once and then every 30 seconds. MDK decides what
expired, and a group waits as a whole. Nothing in it goes while something expired in the last 5 seconds, since clocks differ
(`deferredClockSkew`), or else while something that expired is unread (`deferredUnread`). While nothing was ever marked read, all
that was received is unread. Otherwise the sweep wipes the stored text and the secrets (`pruned`). `secureDeleteExpired` waits
for neither.

| Event | Payload | When |
| --- | --- | --- |
| `messagesExpired` | `{ accountIdHex, groupIdsHex }` | A sweep removed messages of these groups |

MDK does not tell open windows that messages expired: open a window over such a group again when the event comes, and after
`sweepExpiredRetention` or `secureDeleteExpired` removed something. An open conversation does so in
`src/features/conversation/timeline/prunes.ts`: on the event, and when this device changed the timer or rejoined the group
(`noteLocalPrune`).

The presets, the bounds of a custom timer (30 seconds to 365 days in White Noise) and the question before a shorter one are the
screens'. MDK deletes what is older than a new, shorter timer at once.

## Privacy

Text, emoji, votes and ids are in no log, and the types have a `Debug` that shows their name only.

## The fake

It keeps these rules, with the admins each of its groups has.
`receivePollVote(groupIdHex, pollEventIdHex, voterAccountIdHex, optionIds)` is somebody else's vote. A change of the timer has no
system message, and nothing sweeps by itself: `emit("messagesExpired", …)` says that it did.
