# Bubbles

`src/features/conversation/messages/` draws one row of the [timeline](timeline.md): a bubble, or a line about the group.

| File | What it holds |
| --- | --- |
| `Message.tsx` | The row: which kind it is, the bubble, its footer, reactions, system lines, agents' rows |
| `MarkdownView.tsx`, `MessageLink.tsx`, `UnsupportedEvent.tsx` | What is inside a bubble |
| `markdown.ts`, `useMarkdown.ts` | From MDK's parsed Markdown to blocks and runs, bounded; kept up to date while there is a moment in it |
| `device.ts` | The device's locale, time zone and clock, looked at when the app is shown or comes to the front |
| `links.ts`, `punycode.ts`, `bech32.ts` | What may be a link, where it leads, what is said before it opens, what copying it is called |
| `timestamps.ts`, `sanitize.ts`, `rules.ts` | The other rules, without a screen |
| `actions.ts` | What pressing leads to: `useMessageActions()` has the app's own ways to a person, a chat and the browser |
| `fixtures.ts` | Messages of every kind, for tests |

## Using it

```tsx
const actions = useMessageActions({ showFailed, showEdits, showReactions });
<Timeline
  open={open}
  renderMessage={(row) => (
    <Message
      {...row}
      ownAccountIdHex={own}
      group={isGroup}
      actions={actions}
      parts={{ attachments, sticker, poll }}
      loaded={loadedIn(open.state.window?.messages)}
    />
  )}
/>
```

- `loaded` finds the other messages of the window: the quote of a poll that cannot be displayed says so.
- Without `showFailed`, `showEdits` or `showReactions` the thing is shown and is no button. `useActing()` has them, see
  [message-actions.md](message-actions.md).
- With `toggleReaction` each reaction is a button of its own; a hidden one, shown to the keyboard, leads to who reacted.
- `parts` are drawn inside the bubble. Without one, the message says what it has: a file's name, "Sticker", the question.
- A row that shows nothing (a reaction's event, a member's own claim about the group) renders `null` and takes no space.
- Tests make rows of any kind with the fake's `receiveEvent(groupIdHex, { timeline, references })`. It does not parse Markdown:
  give `contentTokens`.

## Rules

- Text of others is made safe before it is shown. A message has at most 8000 characters, 2000 nodes and 24 levels.
- A link has no `href`. Web, mail and phone links ask first and show the host; `marmot:` and `nostr:` ones open a person or a chat
  in the app; everything else is text. Images are links and never loaded. One of more than 16,384 characters is text.
- Links are copied from the sheet, by holding them 500 ms, by their menu, with Ctrl or Cmd and C, and by the hidden "Copy Link"
  buttons that screen readers find after the text.
- Only `openExternal` (`src/backend/external.ts`) leaves the app. In Tauri it hands web links (`http`, `https`) to the system's
  browser through Tauri's opener, whose capability (`src-tauri/capabilities/main.json`) allows nothing else; a mail or phone
  link says that it could not be opened. `window.open` there can replace the app with the page.
- The relays an `nprofile` names are dropped.
- Delivery: `failed` when MDK says why, `sending` while there is no source and nobody confirmed it, else `sent`. What another
  device of the account sent is one's own and `sent`.
- The time is drawn at the end of a run, and wherever there is an edit, a report, a deletion, or a message not yet sent. A screen
  reader has it on all of them.
- A change of the group is shown only when MDK vouches for it.
- Over 900 characters or 12 lines a message is folded; over 8192 bytes, or when its Markdown does not fit the bounds, it opens
  on its own.
