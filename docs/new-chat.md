# New chat

`src/features/people/` is the button New chat of the chat list and what it opens. The back end's side is
[people.md](people.md) and [groups.md](groups.md). Checked against `NewChat.tsx` on 9 December 2026 (#437); the rows
above the people are as #392 and #393 left them, the dead ends as #401 left them.

| File | What it holds |
| --- | --- |
| `NewChat.tsx` | The button, the sheet, the rows above the people, the choice between chats with a person, and the card for a start that failed |
| `usePeople.ts`, `PeopleList.tsx` | The picker: who is listed for what is typed, and how; the invite at its dead ends. For other pickers too |
| `useDirectChat.ts` | Starting a chat with one person, or going back to one |
| `startChat.ts` | Why a chat could not be started |
| `identity.ts` | Names, and what a typed or pasted text looks like |

## The sheet

The pencil beside the list's title, or the desktop menu's New chat, opens it. At the top a search field
("Search by name", since #414; a pasted link, key or name@domain still finds the person), with a paste button where the web view can read the clipboard; on a computer it takes the
focus at once. Below it, in this order: the card of a start that failed, the rows that lead elsewhere, and the people.

## The picker

`usePeople(scopeId, text, excludedAccountIds)` and `<PeopleList>` show one of three things:

- nothing typed: the people of the chats, the latest first;
- a name: those of them who match, and a live search, those followed first;
- a key, a link or an address: the one person it names. `identifierShape` tells them from names, so that a key is never
  sent into a search; what the text is, Rust says. `none` is searched for after all.

Keep `excludedAccountIds` the same array from one render to the next. `trailing` draws what comes after a person, such as a
spinner; with `isChosen` the rows are checkboxes. Who a search finds gets no profile fetched; the first 24 known people without a profile do, and who was named by a
key.

### Dead ends (#401)

With `invite`, which New chat passes, a picker that finds nobody ends in an invite rather than in a bare sentence:

- **Nobody known yet:** the empty hint and an "Invite" button. The hint is
  "Find people by name, scan their code, or send them your link." where the sheet has a link row, else
  "Paste someone’s code or a name@domain address to start chatting."
- **A name that finds nobody** (and the search did not fail): "{name} is not here yet", with "Invite {name}" and the hint
  "Send {name} your invite link. The moment they join, you land in a chat together."
  A search that failed says so, with Retry, and invites nobody.
- **A key, link or address that names nobody**, whatever was wrong with it: one sentence (5.2.7), no invite.

"Invite" makes a new one-time invite and shares it, with "Hi {name}, …" when there is a name (#393). On a phone
"Scan their code" stands beside it and opens Add someone who is here on its Scan tab; a computer has no scanner, and
offers its own code in the rows above instead.

## Starting a chat

A tap on a person looks for chats of two with them, archived and named ones too. With none, MDK's direct chat is started;
else the user picks one or a separate chat, which is a group without a name. One start at a time, and the sheet stays until
it is over. A start that ends after the account was switched opens nothing.

`startFailure` sorts what went wrong into two cards:

| What went wrong | What is shown |
| --- | --- |
| No key package, one that cannot be used, no such identity, or no inbox relay that can be used | "Invite to peoples.chat": "{name} can't get messages in peoples.chat yet. Ask them to open the app, or invite them.", "Invite {name}" (and "Scan their code" on a phone), and Retry |
| Only outdated key packages | "Couldn't start chat": that the person has to update their app, and Retry |
| Anything else | "Couldn't start chat": `userFacingError`, and Retry |

A separate chat whose one member could not be added is sorted the same way (`skippedFailure`). The card can be dismissed.
Retry does the same again: it looks for chats only when looking had failed. An error that says the chat was made opens it.

## Rows that lead elsewhere

`<NewChatButton actions={{ newGroup, addHere, scan, shareLink, copyLink }} />`: a row without a function is not shown.

| Row | Function | Where |
| --- | --- | --- |
| New group | `newGroup` | Everywhere ([new-group.md](new-group.md)) |
| Add someone who is here | `addHere` | Everywhere: the own code with an invite, and on a phone the scanner (#392) |
| Share my invite link | `shareLink` | A phone (one column): the system's share sheet (#393) |
| Copy my invite link | `copyLink` | A computer (two columns): d-new-chat's row, the clipboard (#393) |

`scan` is no row: it is "Scan their code" beside an invite, on a phone (#401).

The app passes them in `NewChatWithSharing` (`src/features/profile/AddSomeoneHere.tsx`). The sheet stays open below what
they open. `Flow` takes the sheet's place, for what lives as long as it does: `NewChatFlow` adds New group
([new-group.md](new-group.md)).

`tests/browser/people/` shows it all: see the top of `people.tsx` there. `tests/browser/new-chat-invite.spec.ts` shows the
dead ends.
