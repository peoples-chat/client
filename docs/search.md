# Search and shared media

`src/features/search/` is searching in a conversation, searching all messages of the account, and a chat's shared media.
The commands are `timelineMessages` ([mutations.md](mutations.md)) and `attachmentHistoryPage`, `attachmentHistoryVersion`
([attachments.md](attachments.md)). Nothing is kept outside MDK: every search reads the history again.

| File | What it holds |
| --- | --- |
| `text.ts` | The words of a query, matching, snippets, the marked ranges |
| `engine.ts` | Reading a chat's history, the cursor through a conversation's matches, the newest 50 of all chats |
| `conversationSearch.ts`, `useConversationSearch.ts` | The search of an open conversation, and its hook (⌘F, ⌘G, ⇧⌘G) |
| `ConversationSearchBar.tsx`, `highlight.ts` | The strip under the header, and the marked words of the current match |
| `useGlobalSearch.ts`, `GlobalSearch.tsx` | Search all messages: the button above the chat list and its dialog (a page on a phone) |
| `handOff.ts` | A result opens its chat with the same query |
| `sharedMedia.ts`, `libraryModel.ts`, `SharedMediaLibrary.tsx` | The shared media library: kinds, months, links; its pages; the screen |
| `SharedMediaSection.tsx` | In a group's details: the newest 12 pictures and films in a strip, and View Shared Media |

## Using it

```tsx
const timeline = useRef<TimelineHandle>(null);
const { search, state } = useConversationSearch({
  scopeId, groupIdHex,
  navigate: (id) => timeline.current?.showMessage(id),
  latestMessageId,            // the chat's newest message: an open search reads again when it changes
  exclusions,                 // blocked people (#244) and hidden messages, which it neither counts nor lands on
});
<PaneHeader actions={<ConversationSearchButton search={search} />}>…</PaneHeader>
<ConversationSearchBar search={search} state={state} container={() => timelineArea.current} />

<DetailsHeader title={t("search.shared-media")} onBack={…} />
<SharedMediaLibrary scopeId={scopeId} groupIdHex={groupIdHex} onGoToMessage={…} />
```

- The search of all messages is in the app: `withGlobalSearch` puts its button before New chat (`src/app/screens.tsx`).
  A result opens its chat with `navigation.presentChat({ groupIdHex, messageIdHex })`; the conversation's search takes the
  query from `handOff.ts` when it starts.
- The search of a conversation is its header's magnifier (`Conversation.tsx`).
- Group details have the Shared Media section (#926); View Shared Media opens the library in the details' column, with
  the details' header and Back. Every tile is a button: a picture that is not there yet is asked for, and opens once it
  is; a film opens. The viewer pages through the library's loaded pictures and films, newest first, and its Go to message
  is `presentChat({ groupIdHex, messageIdHex })`, which closes the details.

## Rules

From White Noise Mac (`ConversationSearch*`, `SidebarGlobalSearch*`, `WorkspaceState+GlobalMessageSearch.swift`) and iOS
(`SharedMediaLibrary*`, `GroupSharedMediaSection.swift`, `AttachmentHistoryPager.swift`):

- A query is cut into words (letters, marks, digits), folded to lower case. A message matches when it has every word in
  the order of the query. Only chat messages (kind 9) that stand: no deleted ones, none that did not reach the group, none
  without text.
- In a conversation the whole history is read once per search, 200 at a time; each keystroke matches it again after
  120 ms. A new query lands on the newest match, which reads "1 of N". ↑, Previous and Return go to older matches, ↓ and
  Next to newer ones, stopping at the ends. A new message reads the history again after 400 ms and counts again without
  moving the reader. A first read that fails says "Search failed"; a later one keeps what was read. Escape empties the
  field, then closes.
- All messages: the visible chats (the list and the archived ones, not those left), 250 ms after typing. The newest 50
  matches, newest first; a chat is read back only until its pages are older than the oldest of 50. The sender is the own
  name, the nickname, the published name, or the start and end of the key. ↓ and ↑ choose a result, Return opens it.
- Shared media: pages of 100, the pictures of custom emoji left out, and up to 20 pages read past when a page holds only
  those. Every 2 seconds the library asks what changed: something added offers Refresh, something gone starts again.
  Pictures by month as MDK orders them. A tile asks for its picture only while it is on the screen, and again when what may
  be downloaded by itself changes; at most 50 MiB, kept drawn at 120 points (`media/thumbnail.ts`). Voice messages, files (and rejected attachments) and links lead to their
  message. Links come from the newest 2000 messages, which it says when there are more; a link opens after a question,
  which warns of a host in `xn--`.
