# New group and requests

The back end's side is [groups.md](groups.md).

| File | What it holds |
| --- | --- |
| `src/features/groups/new/NewGroupSheet.tsx` | `NewChatActionsButton`: New chat, with the two steps of a new group over it |
| `PickPeople.tsx`, `SetUpGroup.tsx` | The steps: who, then name, photo, description and timer |
| `useNewGroup.ts` | The draft, looking people up ahead of time, and creating once |
| `createGroup.ts`, `rules.ts` | The request and what became of it; the rules, without a screen |
| `src/features/groups/requests/Invitation.tsx` | A chat the account is invited to, below the header of `ChatPane` |
| `useInvitation.ts`, `rules.ts` | Who invited, accepting and declining |

## A new group

- The draft lasts as long as New chat is open: back and forth loses nothing. It is gone when the account is switched.
- A key or an address that names somebody chooses them at once and empties the search, as choosing somebody does.
- It needs somebody or a name. Nobody chosen and a name makes an empty group; somebody and no name is named by its members.
- Creating goes ahead without those who cannot be added, opens the group and says why in a toast (`leftOutNotice`). When
  nobody could be added, or it failed, the second step stays with the reason.
- An error that says the group was made opens it. It is never made again.

## An invitation

`ChatPane` shows `<Invitation>` while the row's departure is `pendingInvite`; an ended membership goes before it. Messages are
there to read, without a composer; with none but lines about the group, the sentence that says who invited is. No picture of
anybody is loaded and nothing is marked as read.

- Accepting leaves the chat open. A busy account is asked once more; after that, a timeout or `GroupInviteNotPending`, the
  group is read again, and what it says counts.
- Declining closes the chat (`navigation.closeChat`). It is not confirmed, but when the account was made an admin it is asked
  to step down first; the only admin is told why it cannot decline.

`tests/browser/groups/` shows it all: see the top of `groups.tsx` there.
