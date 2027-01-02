# Timeline

`src/features/conversation/timeline/` shows the messages of a conversation and keeps the reader's place in them. It knows
nothing of bubbles (#222) or the composer (#224); they give it and get from it what follows.

| File | What it holds |
| --- | --- |
| `conversationWindow.ts`, `useConversationWindow.ts` | One conversation's window, kept open, and its commands |
| `intent.ts` | What the reader wants of the window |
| `viewport.ts` | The scroll position: opening, holding still, paging, the down arrow, the pinned date |
| `Timeline.tsx` | What is drawn |
| `days.ts`, `datePinning.ts`, `paging.ts`, `bottom.ts`, `downArrow.ts`, `clusters.ts` | The rules, without a screen |

## Using it

```tsx
const open = useConversationWindow({ scopeId, groupIdHex, messageIdHex });
// open.state.window: header, draft, readState and identities, for the header and the composer
<Timeline
  ref={timeline}
  open={open}
  renderMessage={({ message, cluster, identities, showMessage }) => <Bubble … />}
  empty={invitation}
  onVisible={(ids, isTail) => …}
/>
```

- `messageIdHex` is for opening: changing it opens another window. In an open conversation use `timeline.current.showMessage`,
  as for the navigation's `messageTarget`.
- After sending: `timeline.current.showLatest()`.
- A quote: `showMessage(id)` of its row. The down arrow then leads back to the row.
- `onVisible` is for the read marker. It is silent until the opening position is reached.
- A row may change its height at any time. It may not be drawn outside its place, and it has no margin of its own: the space
  between rows is the timeline's, from the density and `cluster`.

## Rules

- It opens at the first unread message, at the message asked for, or at the end. When that message is gone it opens at the
  end and says so.
- The divider stays above the message that was the first unread one on opening. It is left out when that message is on the
  screen anyway, unless the conversation opened at it.
- At the end (44 px) it follows new messages. Elsewhere nothing that comes, goes or grows moves what the reader sees. Until
  the reader scrolls, the position that was asked for is held instead.
- A page of 50 is asked for three screens before an end, once each time the reader comes there, twice more when it was
  overtaken. The message that is seen is told to MDK first. After a timeout no page is asked for until the next update.
- The down arrow goes to the message a quote was tapped in, then to the first unread one, then to the end. Only the reader's
  own scrolling passes a stop. A stop that left the window is placed by the `orderKey` it had.
- Every message of the window, 200 at most, is in the page, so positions are measured and never estimated.

## Tests

`rules.test.ts` and `conversationWindow.test.ts` need no screen. Scrolling is in `tests/browser/timeline.spec.ts`, on
`tests/browser/timeline/`, which has stand-ins for the chat list, the bubbles and the composer.
