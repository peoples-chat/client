# Composer

`src/features/conversation/composer/` is where a message is written, sent and, until MDK has it, shown; and how far a
conversation is read. The bubbles (#222), the message menu (#226), attachments (#236), voice (#238) and emoji (#239) give it and
get from it what follows.

| File | What it holds |
| --- | --- |
| `useComposer.ts` | The composer of an open conversation, for the screen |
| `Composer.tsx` | What is drawn: the composer, its notices, the draft conflict, the message that was not sent |
| `model.ts` | The text, its draft in MDK, and the sends on their way. One for each conversation of a scope, also without its screen |
| `optimistic.ts` | The rows of what MDK does not show yet |
| `sendQueue.ts` | One after the other |
| `sizeLimit.ts` | 8,000 characters, counted as readers do, with the keys of who is mentioned |
| `mentions.ts` | Names in the text, keys in what is stored and sent |
| `availability.ts` | Whether something can be written, and what stands there if not |
| `sendStatus.ts` | How far an own message got |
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
  Send waits for them. The model keeps them in `state.attachments`; `changeDraft` changes them in its queue.

## Rules

- A send is a row at once, and the composer is empty. It is put in the draft, and the draft is sent by its revision. The sends of a
  conversation are admitted in order; what is typed meanwhile is saved after them.
- MDK's row with the same token takes the place of ours. A row MDK did not admit stays as failed: its text stays in the draft too,
  so that it survives the app, and is in the composer again when the conversation is opened again. That lasts until something
  else is saved; from then on the draft is what is typed.
- When the draft changed elsewhere before a send took it, "Keep my draft" saves what was sent, or what was typed since.
- When nobody knows whether MDK admitted it, the row stays and is not offered to be sent again.
- A failed row of ours is sent again with a new token. One of MDK's is delivered again (`retryGroupConvergence`), never sent again.
- While one of MDK's is delivered again it shows as sending, for six attempts at most, and can be neither retried nor discarded. It
  is sent once relays took it (`published`) or its row says so. `GroupUnrecoverableRepairRequired` ends the attempts; after
  `AccountWorkerResponseTimedOut` MDK's row is read first. `composing.open` has the rows as they show (`state.deliveries`).
- A text MDK refused for its size goes back to the composer if that is empty.
- A media message is a row at once too, sent by the back end's outbox ([attach.md](attach.md), #1080). A text sent while one is
  on its way waits for it, without the draft, so that they are admitted in the order they were sent.
- While the runtime is suspended, drafts wait. A send goes out without its draft, which is cleared after it.
- Return sends, Shift and Return makes a new line. With a keyboard on the screen, Return makes a new line.
- On a computer a chat opens with the cursor at the end of the text (U16, #417), once its draft is read; not over a dialog, a menu,
  a search with something in it or another field. A composer that comes later (an invitation accepted, a thread closed) takes
  no focus. A phone never does: it would raise the keyboard. `tests/browser/composer-focus.spec.ts`.
- Nothing is sent before the draft was read. One that cannot be read does not hold up sending.
- `composing.onVisible` tells the core what is on the screen while the app is in front, and that nothing is when it goes to the
  background or the window is hidden (`markSeen`, [messages.md](messages.md)).

## Tests

`*.test.ts` need no screen. The rest is in `tests/browser/composer.spec.ts`, on `tests/browser/composer/`, with stand-ins for the
bubbles and the buttons of other features.
