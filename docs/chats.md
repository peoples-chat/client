# The chat list

`core/crates/domain/src/chats/list/` has the chat list's types and the differences between two states of a window;
`core/crates/domain/src/api/chats.rs` the commands. They are a layer over `marmot-app`'s chat list windows: MDK selects the
title, the picture, the preview, the badge, the order and what a row's menu offers.

| File | What it holds |
| --- | --- |
| `chats/query.rs` | Views and filters |
| `chats/row.rs` | One chat, named as MarmotKit's `PresentedChatRowFfi` and `ChatListRowFfi` |
| `chats/window.rs` | `ChatListWindowUpdate`, and `ChatListDiff`, which makes it |
| `src/backend/chatList.ts` | `followChatList`: a window for the screens |
| `src/backend/chatListQuery.ts` | Search queries, waiting for a list that is not ready, mute lengths |

## Commands

They take the scope's id, so one that comes after a switch of accounts fails with `scopeClosed`. They fail with an
`OpenError` (see [subscriptions.md](subscriptions.md)); a window's commands with a `CommandError`. A group id is hex of any
case; a bad one is `InvalidHex`.

| Command | What it does |
| --- | --- |
| `openChatListWindow(scopeId, query, initialRows, channel)` | A live window. 1 to 100 rows, or null for 50; else `ChatWindowInvalidLimit` |
| `pageChatListWindow(subId, sequence, direction, count)` | 1 to 100 more rows. The window keeps 200 |
| `setChatListWindowAnchor(subId, sequence, groupIdHex)` | The row the user looks at. Outside the window: `ChatWindowAnchorOutside` |
| `returnChatListWindowToTop(subId, sequence)` | Drops the anchor |
| `chatListIds(scopeId, query)` | Every id the query matches, beyond any window: select-all and search |
| `revalidateChatListIds(scopeId, query, groupIds)` | Those that still match, in the caller's order. Before a bulk action |
| `presentedChatListRow(scopeId, groupIdHex)` | One chat, or null |
| `setChatPinned(scopeId, groupIdHex, pinned)` | A new pin goes on top. Archived: `InvalidChatPin` |
| `setPinnedChatOrder(scopeId, orderedGroupIds)` | Names every pinned chat once, else `InvalidChatPin` |
| `chatNotificationSettings(scopeId, groupIdHex)` | Whether it is muted, and until when |
| `setChatMuted(scopeId, groupIdHex, mutedUntilMs)` | Unix milliseconds, or null until it is unmuted |
| `clearChatMuted(scopeId, groupIdHex)` | Unmutes |
| `setChatManuallyUnread(scopeId, groupIdHex, manuallyUnread)` | The user's own mark. What was read stays read |
| `initializeChatReadState(scopeId, groupIdHex)` | The first time a chat is opened: what is there counts as read |
| `setGroupArchived(scopeId, groupIdHex, archived)` | Archiving also unpins |

For a chat the account does not have, `presentedChatListRow`, `setChatManuallyUnread` and `initializeChatReadState` answer
null; the other commands that name one chat fail with `UnknownGroup`.

What the user does (pin, mute, mark, archive, open a chat the first time) first brings a suspended runtime back. Reads,
`chatNotificationSettings` too, fail with `runtimeUnavailable`.

There are no events: every change comes over the open windows.

## Windows

The snapshot and each update are a `ChatListWindowUpdate`: `order` has the ids of all rows, `upserts` the rows that are new
or changed, `removed` the ids that left. The snapshot has every row. A row is not sent again when only `updatedAt` moved,
which MDK writes each time it rebuilds a row.

- A command takes the sequence that is shown. It answers with the sequence that has its result; the rows come over the
  channel, so that no state arrives twice or out of order. Updates in the background leave the sequence usable; a command
  that moved the window does not (`ChatWindowStale`).
- A window that ended or was closed answers `ChatWindowClosed`.
- `anchor` says where the row the user looks at is now: `retained`, `recovered` (it left, this is the nearest one),
  `reset` (all of them left) or `top`.
- Opening waits while MDK prepares the first rows, until the account is switched.

`followChatList(backend, scopeId, query, handlers)` does this for a screen: it puts the differences together, runs commands
one after the other, and opens again when the window ends. A row that did not change stays the same object.

```ts
useEffect(() => {
  const window = followChatList(backend, scopeId, unfilteredQuery("chats"), { onChange: setList, onError: showTrouble });
  return () => window.stop();
}, [backend, scopeId]);
```

## Queries

A query is a view (`chats`, `unread`, `archived`, `left`) and a filter: a flat list of nodes, where `all`, `any` and `not`
name their children by index. Node 0 is the root. A malformed filter is `InvalidChatListQuery` with the reason. A chat that
is both archived and left is in `left` only.

`messageText` looks through messages, so a window refuses it. A search is `untilListReady(() => chatListIds(scopeId,
searchQuery(text, view)))`, and the window that shows it `searchWindowQuery(ids, view)`, of the first 500. Select-all and
bulk actions use the first of the two queries.

MDK answers `ChatPresentationNotReady` rather than with a part of the list. `untilListReady` asks again, with
`REVALIDATION_RETRY` for `revalidateChatListIds`.

## Privacy

Rows hold names and message text: every type has a `Debug` that shows its name only. A group picture's keys, nonce and
upload secret stay in Rust. `avatar` of type `remoteImage` is where the picture came from; the web view never loads it.

## The screen

`src/features/chats/` is the section "chats" of the shell.

| File | What it holds |
| --- | --- |
| `ChatList.tsx` | The list: search, filters, its states, and which row is swiped or has its menu open |
| `ChatRows.tsx`, `viewport.ts` | A window's rows: those on screen are drawn; paging, anchors, and keeping the row looked at in its place |
| `ChatRow.tsx`, `preview.ts`, `groupSystem.ts`, `relativeTime.ts`, `text.ts` | What a row says |
| `SwipeRow.tsx`, `ChatMenu.tsx`, `actions.ts`, `useChatActions.ts` | The actions: which, how they are offered, and doing them |
| `FirstRun.tsx` | The first steps of a new account |
| `ChatPane.tsx` | An open chat's header, and the pane with none open |
| `useChats.ts` | The account's scope, windows and searches as hooks |

- Every row has the same height, so a row's place is known without drawing it. The rows are positioned; the one with the
  focus is always drawn.
- `isBuilt` in `actions.ts` hides an action whose command does not exist: leaving, deleting.
- Mark as read (offered when MDK's `canMarkRead`: unread messages or the user's own mark) is
  `markTimelineMessageRead` with the row's `lastMessage`, which reads all before it and clears the mark too; a chat without
  messages only has its mark cleared (`ChatsListView.swift`, `markRead`).
- Opening a chat first calls `initializeChatReadState`, once for each `createConversationWindow`, and opens the window
  when it answered or failed (`WorkspaceState+Timeline.swift`). Without a read state MDK counts nothing as unread.
- `<ChatList firstSteps={{ invite, linkDevice }} />`: a first step without a function is not shown.
- One card above the chats (#409, UI spec 5.2), the first that is due in `listCards` (`listCard.ts`): a device (the device
  banner, most urgent first); "History may be incomplete" (several are one card with their count, each dismissed on its
  own); the card about people (#396); notifications off, once; backing up the profile, after the first real chat and once
  more a week later (#410, [key-export.md](key-export.md)); bringing chats over (`BringChatsCard` in
  `src/features/devices/NewDeviceOffer.tsx`, #422). A new card goes in that order, and in `firstCard`'s call in `ChatList.tsx`.
- One band at the top of the app (`App.tsx`, `bandOf` in `src/app/connectivity.ts`): "No internet. Radio is on.", "Waiting
  for internet connection", "Connecting…" while the runtime starts again; the first that holds.
- The conversation goes under the header in `ChatPane`, where an invitation is ([new-group.md](new-group.md)), and New chat into `ListActions` (`src/app/screens.tsx`).
- `tests/browser/chats/` shows the list on chats of its own: `?chats=none`, `?chats=500`, `?first`.

## The fake

Every account of the fake has the same eight chats (`src/backend/fake/chats.ts`): one of each kind the list shows. The
commands change them, and open windows follow. `createFakeBackend({}, { seedChats })` has others, for the list and the
conversations alike. Of messages it knows each chat's last one, and it only approximates what MDK decides in `actions`.
A chat has one read state: what a conversation marks as read, the list shows, and the list's mark is the conversation's.
