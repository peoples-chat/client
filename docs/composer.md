# Composer

`src/features/conversation/composer/` is where a message is written and sent; and how far a conversation is read. The core
keeps the composer: its draft, who is mentioned and its sends (`core/crates/domain/src/conversation/composer/`,
[messages.md](messages.md#the-composer)); the page shows it and tells it each change. The bubbles (#222), the message menu (#226), attachments (#236), voice (#238) and emoji (#239) give it and
get from it what follows.

| File | What it holds |
| --- | --- |
| `useComposer.ts` | The composer of an open conversation, for the screen |
| `Composer.tsx` | What is drawn: the composer, its notices, the draft conflict, the message that was not sent |
| `model.ts` | The field's text and what the core's composer says. One for each conversation of a scope, also without its screen |
| `optimistic.ts` | The rows of what MDK does not show yet |
| `sizeLimit.ts` | 8,000 characters, counted as readers do |
| `mentions.ts` | What is typed after an "@", and who can be picked for it |
| `textComposer.ts` | The field's text and what the core's composer of an answer in a thread or of an edit says |
| `availability.ts` | Whether something can be written, and what stands there if not |
| `failedSend.ts` | Trying again and discarding |

## Using it

```tsx
const open = useConversationWindow({ scopeId, groupIdHex, messageIdHex });
const composing = useComposer({ open, scopeId, accountIdHex, groupIdHex });
<Timeline ref={timeline} open={composing.open} onVisible={composing.onVisible} renderMessage={…} />
<Composer composing={composing} onSent={() => timeline.current?.showLatest()} leading={…} trailing={…} idle={…} />
```

- The timeline gets `composing.open`, which has the rows of what is on its way. Their ids are no message ids: `pendingIdOf` tells
  them apart, and nothing but `retry` and `discard` takes them.
- `sendStatus(row)` is `received`, `sending`, `sent` or `failed`. A press on a failed one opens `<FailedSendDialog>`.
- A reply: `composing.model.setReply(messageIdHex)`.
- With `editing` it edits a sent message, see [message-actions.md](message-actions.md).
- An invitation has no composer: `availability` is null.
- `leading` and `trailing` are for the buttons of other features; `idle` is what a phone shows where the send button comes.
- `attachments` is the draft's files, see [attach.md](attach.md): their tray shows above the text, they are something to send, and
  Send waits for them. The core's composer has them in `state.attachments`, and those on their way in `state.staging`; it
  changes them while nothing else changes the draft.
- `composing.candidates` are who can be mentioned: the core's `members`, with what tells two of one name apart.

## Rules

- Send empties the composer at once; the core sends the text, or the draft's attachments with it, behind the screen, and
  the window shows it as on its way. The core's rules are in [messages.md](messages.md#the-composer).
- What the core says is shown once it has every change the page made: a keystroke is never undone by an answer to an older
  one, and the text from before a Send does not come back, unless the core refused the message.
- A text that is too long by what the core counted last is not sent, and the composer says so; the core refuses what was
  typed after it counted.
- When the draft changed elsewhere, "Keep my draft" saves what is written over it, "Use saved draft" shows the other one.
- A failed row is sent again by the core ([messages.md](messages.md#sends)), or discarded.
- Return sends, Shift and Return makes a new line. With a keyboard on the screen, Return makes a new line.
- On a computer a chat opens with the cursor at the end of the text (U16, #417), once its draft is read; not over a dialog, a menu,
  a search with something in it or another field. A composer that comes later (an invitation accepted, a thread closed) takes
  no focus. A phone never does: it would raise the keyboard. `tests/browser/composer-focus.spec.ts`.
- Nothing is sent before the draft was read. One that cannot be read is said once, and does not hold up sending.
- What is written is saved when the chat is left and when the app goes to the background (`flushComposer`).
- `composing.onVisible` tells the core what is on the screen while the app is in front, and that nothing is when it goes to the
  background or the window is hidden (`markSeen`, [messages.md](messages.md)).

## Tests

`*.test.ts` need no screen. The rest is in `tests/browser/composer.spec.ts`, on `tests/browser/composer/`, with stand-ins for the
bubbles and the buttons of other features.
