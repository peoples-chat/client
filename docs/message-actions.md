# Message actions

`src/features/conversation/actions/` is what can be done with a message: reply, edit and its history, delete, hide, react and who
reacted, copy, information, and choosing several. The bubbles ([bubbles.md](bubbles.md)), the [composer](composer.md) and the
[timeline](timeline.md) give it and get from it what follows.

| File | What it holds |
| --- | --- |
| `useActing.ts` | What the user is doing with the messages of an open conversation, for the screen |
| `ActionRow.tsx` | Around a bubble: holding it, its other mouse button, its button, and choosing it |
| `ActionMenu.tsx`, `menuLayout.ts` | The lifted message with its reactions and its menu, and where they are |
| `ActionLayer.tsx` | The sheets and dialogs, and what takes the composer's place (`ActionFooter`) |
| `EditHistorySheet.tsx`, `InfoSheet.tsx`, `ReactionsSheet.tsx` | The sheets |
| `useEditing.ts` | Editing in the composer |
| `model.ts` | Deleting and reacting; the core shows them at once and takes them back when MDK refuses |
| `reactions.ts`, `rules.ts`, `quickReactions.ts` | Who reacted, in order, what a message offers, and the user's own reactions |

## Using it

```tsx
const composing = useComposer({ open, scopeId, accountIdHex, groupIdHex });
const acting = useActing({ composing, scopeId, accountIdHex, groupIdHex, group, extraActions, emojiPicker });
const actions = useMessageActions(acting.bubble);
const message = (row) => <Message {...row} actions={actions} … />;
<Timeline open={acting.open} renderMessage={(row) => <ActionRow acting={acting} row={row}>{message(row)}</ActionRow>} … />
<ActionFooter acting={acting}><Composer composing={composing} onEditLast={acting.editLast} … /></ActionFooter>
<ActionLayer acting={acting} renderMessage={message} />
```

- The timeline gets `acting.open`: with what is on its way, and without what was just deleted for the user, which the core's
  window then leaves out too. The composer keeps `composing`.
- `extraActions(row)` are other features' (votes #240, report and block #244): after the edit history, or before Delete.
- `emojiPicker({ onPick, onClose })` is #239's. Without it there is no "More reactions". It also writes the user's own six
  reactions, a JSON list under `quickKey`.
- `group` is false in a chat of two, where no admin may delete another's message.
- The whole of it is put together in `tests/browser/actions/actions.tsx`.

## Rules

- Menu: Retry send, Reply, Forward, Edit, View edit history, Copy, Select, Info, Delete. A deleted message and one MDK does not
  know yet have none. Forward, and "Forward selected messages" in the selection bar, open [forwarding](forward.md).
- Only own chat messages (kind 9) that are there can be edited. One that may not be published yet is edited by its token.
- Editing replaces the composer. The draft underneath does not change. Escape ends it; the arrow up in an empty composer begins it.
  When the message is deleted meanwhile, the text stays and saving says it failed. The core keeps the text that is sent and
  who it mentions ([messages.md](messages.md#the-composer)).
- Deleting for everyone: where the user can send, own messages, and valid chat messages of others for an admin of a group. It goes
  by MDK's row of that moment.
- Deleting for me is `hideMessage`: the core keeps it on this device, for this account and conversation, and leaves it out of the
  window, the search and the gallery (`core/crates/domain/src/conversation/withheld.rs`). Wiping the account forgets it; signing
  out does not. A quote of it still shows. 0.1.16 kept it in the web view, which hands it over once.
- A message that never left the device (`local_publish_failed`) is discarded, not deleted.
- Taking a reaction back takes all own ones of the message back. So a press does that only when it is the only one there can be;
  otherwise it opens who reacted, with "Remove all my reactions". Another's reaction is added by a press when it is one emoji;
  a custom one or text opens who reacted. Each reaction says which (`press`: `add`, `removeAll` or `details`), from the core
  (`core/crates/domain/src/conversation/mutations/press.rs`). The picker adds any emoji the account did not react with.
- Additions of different reactions may overlap. Nothing overlaps taking back.
- Who reacted is read again with every revision of the conversation. What the user just did follows the row.
- Selected messages are deleted for everyone, so all of them must allow that. Copied, they have a blank line between; media without
  a caption is copied as its label.
