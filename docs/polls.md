# Polls

`src/features/polls/` is asking a group, voting, and who voted. The commands are in [mutations.md](mutations.md).

| File | What it holds |
| --- | --- |
| `usePolls.tsx` | The polls of an open conversation, for the screen, and the button of a new one |
| `PollCard.tsx` | A poll in its bubble |
| `PollComposer.tsx` | A new poll |
| `PollVotesSheet.tsx` | Who voted for what |
| `model.ts` | Asking, and a press on an option |
| `rules.ts` | What a poll shows and takes, without a screen |
| `fixtures.ts` | Polls of every kind, for tests |

## Using it

```tsx
const polls = usePolls({ composing, scopeId, accountIdHex, groupIdHex, editing, onSent: () => timeline.current?.showLatest() });
const acting = useActing({ …, extraActions: polls.extraActions });
<Message … parts={{ poll: polls.part }} />
<Composer … leading={<PollButton polls={polls} />} />
{polls.layer}
```

- In the app the menu of attachments has the entry, in place of the button: `polls.openComposer`, where `polls.canCreate`
  (`src/features/conversation/Conversation.tsx`). There View Votes is in one menu with the safety actions.
- `tests/browser/polls/polls.tsx` puts the polls together alone, with the button.

## Rules

- 2 to 10 different options, 256 bytes each; a question of 1024. Blank options do not count. Capitals and accents make no
  difference. Text loses its controls, and line breaks become spaces.
- It ends never, or an hour, a day or a week after it is sent. It closes on the screen at that time, or up to ten seconds
  later after the computer slept.
- Direct chats have polls too. A poll written while answering a message answers it.
- The composer closes when MDK took the poll, or when nothing can be written there any more.
- A vote replaces the one before, and cannot be taken back here. (MDK v0.20.0 can withdraw a vote; the app does not offer it yet.) Only what MDK counted is shown; a vote on its way has a
  spinner. The core decides what a press votes for and keeps the vote on its way (`voteInPoll`, [mutations.md](mutations.md)):
  the page shows the row's `pendingSelection`. Votes may overlap: when the newest fails, the one before it is on its way
  again.
- MDK counts a voter's vote with the newest second, and of one second the one whose event id sorts last. So a vote waits for
  the second after the account's last send to the group (`messages/order.rs`, as messages do): a vote changed at once
  counted half of the time, and its spinner stayed (#1037).
- There is no voting where nothing can be written, nor in a poll that did not get to the group. The votes can be seen there.
- The core keeps who voted (`openPollVotes`, [mutations.md](mutations.md)): the sheet shows what it says, and asks for more.
