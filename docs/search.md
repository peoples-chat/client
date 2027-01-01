# Search and shared media

`src/features/search/` is searching in a conversation, searching all messages of the account, and a chat's shared media.
The commands are `searchMessages` and `conversationSearchMatches` (`core/crates/domain/src/api/search.rs`, over `core/crates/domain/src/conversation/search/`), `timelineMessages` for the
links of the library ([mutations.md](mutations.md)), and `attachmentHistoryPage`, `attachmentHistoryVersion`
([attachments.md](attachments.md)). Nothing is kept outside MDK: every search reads the history again.

| File | What it holds |
| --- | --- |
| `text.ts` | Where the core's words are in the text a conversation shows, to mark them |
| `engine.ts` | The two search commands and the cursor through a conversation's matches |
| `core/crates/domain/src/conversation/search/` | The words of a query, reading the pages and matching them where they are stored, and the snippets |
| `core/crates/domain/src/api/search.rs` | The chats a search of all messages reads, the senders' names and the chats' rows |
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
});
// The core finds nothing of blocked people (#244) nor what was deleted for the user. When either changes, an open search
// reads again: search.historyDidChange().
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
- In a conversation every match of the whole history is found, 120 ms after each keystroke. A new query lands on the
  newest match, which reads "1 of N". ↑, Previous and Return go to older matches, ↓ and Next to newer ones, stopping at the
  ends. A new message looks again after 400 ms and counts again without moving the reader. A query whose matches cannot
  be found says "Search failed"; a recount that fails keeps what was found. Escape empties the field, then closes.
- All messages: the visible chats (the list and the archived ones, not those left), 250 ms after typing. The newest 50
  matches, newest first; a chat is read back only until its pages are older than the oldest of 50. The sender is the
  account's nickname for them, the name known of them here (a profile's, or this device's label for one of its own
  accounts), or the start and end of the key. ↓ and ↑ choose a result, Return opens it. A query of only signs has no
  words and shows nothing.
- Shared media: pages of 100, the pictures of custom emoji left out, and up to 20 pages read past when a page holds only
  those. Every 2 seconds the library asks what changed: something added offers Refresh, something gone starts again.
  Pictures by month as MDK orders them. A tile asks for its picture only while it is on the screen, and again when what may
  be downloaded by itself changes; at most 50 MiB, kept drawn at 120 points (`media/thumbnail.ts`). Voice messages, files (and rejected attachments) and links lead to their
  message. Links come from the newest 2000 messages, which it says when there are more; a link opens after a question,
  which warns of a host in `xn--`.

## Searching in Rust (#957)

The Mac reads MDK's pages of 200 full records in its own process. Here each page crossed IPC as JSON and was parsed in
the web view, and a query with fewer than 50 matches read every page of every chat. Timed over 50,000 messages in 20
chats (`core/crates/domain/examples/search_timing.rs`, then `node scripts/search-timing.ts`; optimised build on an M-series Mac), a search
without a match took:

| Part | Then | Now |
| --- | --- | --- |
| MDK's pages (250 of them) | 0.37–0.75 s | 34–41 ms with MDK's filter (below); 0.39–0.49 s without |
| Records, Markdown and JSON in Rust | 0.13–0.29 s | none |
| Across IPC | 61.8 MB in 250 calls | the matches only, in one call: 50 hits, or 214 kB for 1,218 in one chat |
| Parsing and matching in the web view | 0.25–0.30 s | none |

About 0.8–1.3 s then, before the IPC transfer itself, which was not timed; a search in one chat of 2,500 messages now
takes 1–30 ms. A debug build is about five times slower in Rust, and a phone slower again.

So `searchMessages` and `conversationSearchMatches` read the pages in Rust and answer the matches only, with the Mac's
algorithm. The front end sends the query as it was typed; Rust cuts it into words (`text::words`) and folds the text the
same way (NFC, lower case). Both answer the words: the conversation marks them in the current match, and a query without
any shows nothing. `searchMessages` also picks the chats, names the senders, cuts the snippets and adds each chat's row.
When a word is ASCII letters and digits, MDK's own `search` filter narrows the pages to rows with the longest such word:
a run of ASCII letters and digits in the composed text is the same run in the text before composing, so the filter never
drops a row that matches (`the_narrowed_pages_find_what_all_pages_find`). A query without such a word reads every page.
A new search of the same kind stops the one before at its next page, as the Mac cancels its task; that one answers
`Runtime`, which nobody waits for. The links of the shared media library are read the same way (`sharedLinks`,
`conversation/search/links.rs`): Rust reads the newest 2000 messages and answers their links, and where it stopped when
there are more. The fake answers these commands from its own messages with the same rules
(`src/backend/fake/areas/search.ts`).
