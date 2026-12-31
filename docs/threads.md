# Threads

A thread is the answers to one message, kept apart from the conversation (NIP-22 comments, kind 1111). They are translated
from the White Noise app for Linux, the only one with a thread view (`whitenoise-linux/app/threads.odin`); the others show a
thread message as a reply to its parent.

| File | What it holds |
| --- | --- |
| `core/crates/domain/src/api/threads.rs` | `sendThreadMessage`, over MDK v0.19.0's `send_thread_message` |
| `core/crates/domain/src/api/threads_tests.rs` | The command over a runtime and a relay in the test, never a public one |
| `src/backend/fake/areas/threads.ts` | The fake's answer, with MDK's rules |
| `src/features/conversation/threads/useThreads.tsx` | The stack of open threads, what the timeline leaves to them, the count under a message, Reply in thread |
| `src/features/conversation/threads/ThreadView.tsx` | An open thread: its bar, its root, its answers, and the composer that answers in it |
| `src/features/conversation/threads/model.ts` | What is written in a thread, and its send |
| `src/features/conversation/threads/rules.ts` | Which messages a thread has and whether it can be answered, without a screen |
| `tests/browser/threads/` | A thread whose conversation is not read yet, or could not be |

## The command

`sendThreadMessage(scopeId, groupIdHex, parentMessageIdHex, text, tags) → SendSummary`, which fails with an `OpenError`.

- The parent must be stored here and not deleted. Its thread gives the root; a parent outside any thread is the root itself,
  so threads nest to any depth. MDK makes the `E`, `K`, `P`, `e` and `k` tags from the parent's row, and the `p` tags of the
  people mentioned.
- `tags` are others, such as NIP-30 `emoji`: at most 64, of 16 KiB together. A thread's own tag in them is refused (`Runtime`).
- A parent or root MDK does not have is `Runtime` with `thread parent is unavailable` (or `root`) in `details`. Nothing is
  sent. `rules.ts`'s `isUnavailableParent` knows it.
- It answers once the message was published, as `createPoll` does; one relays refused stays as `local_publish_failed`.
- A wrong id is `InvalidHex`; a command after a switch of accounts is `scopeClosed`. It logs nothing.

Reading needs no command: each row of a conversation window has `thread: { rootMessageIdHex, parentMessageIdHex }` (null
outside a thread). MDK names the parent as `replyToMessageIdHex` too, with its `replyPreview`: that is how a client without a
thread view shows the message, as a reply.

## The screen

```tsx
const threads = useThreads({ composing, open: visible, scopeId, groupIdHex, accountIdHex, timeline });
const acting = useActing({ …, extraActions: (row) => [...threads.extraActions(row), …] });
<Timeline open={threads.main} renderMessage={(row) => <>{…}{threads.chip(row)}</>} />
// while threads.current !== null, in the timeline's and the composer's places:
<ThreadView threads={…} ownAccountIdHex={accountIdHex} open={visible} renderMessage={…} renderRoot={message} />
<ThreadComposer threads={threads} />
```

- **Outside a thread** a thread message is not shown: its parent has "1 reply" / "N replies" under it, which opens the thread.
  One whose parent is not loaded is shown where it is, with its quote of the parent, as other clients show it. Deleted answers,
  another's or your own, stay in the thread and are not counted, as in Linux (`loaders.odin` leaves the loop for a deleted
  record before `thread_counts[parent] += 1`), so a thread whose only answer is deleted has no count under its parent.
- **Reply in thread** is in every message's menu but that of the open thread's root (`menus.odin`), after Reply. **Reply** is
  not offered on a thread message: a reply cannot carry the thread's tags.
- **The thread**: a bar with Back, "Thread" (or "Thread · 2" one level deeper) and its root's sender and first line; the
  root, without its menu (its Reply would answer outside the thread); the rule "• THREAD •"; the answers to the root, oldest first, each with its own count. A thread message quotes only
  what it names in a `q` tag. Opening a thread ends the reply that was being written in the conversation.
- **Leaving**: Back, or Escape while the thread's composer is empty, goes one level back. In the conversation the root is shown
  and its count has the focus.
- **Answering** waits while the root is checked ("Checking the original message…"), is gone ("Original message unavailable")
  or could not be checked ("Couldn't check the original message. Please try again."): that stands above the composer, Send is
  off, and pressing Return says it in a toast. What was written stays. MDK v0.19.0 has no call that checks the root, so the
  conversation's window does: the root is loaded, not deleted and has a sender. A root that was seen and is paged out stays
  answerable; MDK checks it on sending.
- A failed send gives the text back to the composer and says why; MDK's "parent is unavailable" is "Original message
  unavailable".
- The thread composer is the core's ([messages.md](messages.md#the-composer)). It has mentions and the length limit of the
  conversation's composer, and no draft, attachments, polls, stickers, emoji or voice (see the report of #917).
