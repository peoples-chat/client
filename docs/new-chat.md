# New chat

`src/features/people/` is the button New chat of the chat list and what it opens. The back end's side is
[people.md](people.md) and [groups.md](groups.md).

| File | What it holds |
| --- | --- |
| `NewChat.tsx` | The button, the sheet, the choice between chats with a person, and the card for a start that failed |
| `usePeople.ts`, `PeopleList.tsx` | The picker: who is listed for what is typed, and how. For other pickers too |
| `useDirectChat.ts` | Starting a chat with one person, or going back to one |
| `startChat.ts` | Why a chat could not be started |
| `identity.ts` | Names, and what a typed text looks like |

## The picker

`usePeople(scopeId, text, excludedAccountIds)` and `<PeopleList>` show one of three things:

- nothing typed: the people of the chats, the latest first;
- a name: those of them who match, and a live search, those followed first;
- a key, a link or an address: the one person it names. `identifierShape` tells them from names, so that a key is never
  sent into a search; what the text is, Rust says. `none` is searched for after all.

Keep `excludedAccountIds` the same array from one render to the next. `trailing` draws what comes after a person, such as a
spinner; with `isChosen` the rows are checkboxes. Who a search finds gets no profile fetched; the first 24 known people without a profile do, and who was named by a
key.

## Starting a chat

A tap on a person looks for chats of two with them, archived and named ones too. With none, MDK's direct chat is started;
else the user picks one or a separate chat, which is a group without a name. One start at a time, and the sheet stays until
it is over. A start that ends after the account was switched opens nothing.

| What went wrong | What is shown |
| --- | --- |
| No key package, one that cannot be used, or no such identity | An invitation to share, and Retry |
| Only outdated key packages | That the person has to update their app, and Retry |
| Anything else | `userFacingError`, and Retry |

Retry does the same again: it looks for chats only when looking had failed. An error that says the chat was made opens it.

## Rows that lead elsewhere

`<NewChatButton actions={{ newGroup, scan, showCode, shareLink }} />`: a row without a function is not shown. Pass them in
`src/app/screens.tsx`. The sheet stays open below what they open. `Flow` takes the sheet's place, for what lives as long as it
does: `NewChatFlow` adds New group ([new-group.md](new-group.md)).

`tests/browser/people/` shows it all: see the top of `people.tsx` there.
