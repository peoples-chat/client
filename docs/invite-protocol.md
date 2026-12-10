# Invite protocol: one-time invite links

How a one-time invite link works, written down before any code (#390, card 1 of the UI spec's P0 plan, parent #389),
as [presence-protocol.md](presence-protocol.md), [device-linking-protocol.md](device-linking-protocol.md) and
[recovery-protocol.md](recovery-protocol.md) are for theirs. Nothing here is built by this document. The page on
`on.peoples.chat` and the profile link are planned in [invite-links.md](invite-links.md); where the two notes meet,
that one wins.

Words used here: the **inviter** makes and shares the link. The **joiner** opens it. A **request** is a direct chat that
reached the inviter but that the inviter has not accepted: MDK's pending invitation (`pending_confirmation`), which the
app shows as "Wants to chat with you" with Block, Delete and Accept (`docs/ui-decisions.md`, #980). **MDK** is
`marmot-app` v0.22.0 (tag `v0.22.0`, commit `6ef5a348`), which the app pins in `src-tauri/Cargo.toml`.

## 1. Summary

- **Two links.** The profile link `https://on.peoples.chat/<npub>` never ends, anyone can use it, and it leads to a
  request. The invite link is the same with `#<token>`: it is for one person, works once, for 7 days, can be turned off,
  and skips the request (Brian, 9 December 2026).
- **The token** is 16 random bytes, written as 22 characters of unpadded base64url. Only the inviter's device that made
  the link keeps it, in a file of the app beside MDK's folder. It is after the `#`, so no web server ever receives it.
- **It travels in the chat.** The joiner's app starts the direct chat as for any person, and sends the token as a hidden
  message of the app's own kind, **9910**, the kind the old app used. MLS carries it to the inviter's devices.
- **The inviter's app accepts by itself** only when everything holds: a token of its own, unused, not turned off, under
  7 days old, sent by the other person of a request of two. Then it marks the token used and accepts the request.
  Anything else stays an ordinary request: nothing is refused and nothing is said to the joiner.
- **The token message never shows**: not in the conversation, the chat list's preview, the unread count, search or a
  notification, as call signals (kind 10) are kept out today.
- **MDK allows all of this, as it is:** a device reads the messages of a chat it has not accepted, and a message of
  kind 9910 can be sent and received there ([section 3](#3-confirmed-in-mdk)). No change to MDK or the Marmot spec is
  needed. Registering kind 9910 with Marmot is #349.
- **Limits** ([section 8](#8-limits-and-questions-for-brian)): only the app accepts, not the iPhone's notification
  extension; only the device that made the link knows the token; the joiner cannot tell a good token from a used one;
  a White Noise device of the same profile shows the token message as an "Unsupported" card.

## 2. The two links

| | Profile link | Invite link |
| --- | --- | --- |
| Form | `https://on.peoples.chat/<npub>` | `https://on.peoples.chat/<npub>#<token>` |
| Lasts | For ever | 7 days from when it was made |
| Who can use it | Anyone, any number of times | One person, once |
| Turned off | Cannot be | Can be, by the inviter, at any time |
| What the inviter sees | A request | The chat, accepted by the inviter's app |
| Made by | `profileLink` in `src/features/profile/rules.ts`, today | The inviter's app, per invitation (a later card) |

- **The same page.** Without the app, both open the profile page of [invite-links.md](invite-links.md). The page never
  sees the token. With White Noise, the page's "Open in White Noise" button opens the profile there: that is a request,
  as White Noise sends no token (Brian, 9 December 2026: the page's button is enough).
- **Reading the link.** The `#` part is a token only when it is exactly 22 characters of `A`–`Z`, `a`–`z`, `0`–`9`, `-`
  and `_`. Anything else after the `#` is ignored and the link is a profile link, as `parseLink` in
  `src/features/lock/links.ts` already does with every `#` part today.
- **Not a handle.** `https://on.peoples.chat/<handle>` is a spike (Brian, 9 December 2026), outside this note.

## 3. Confirmed in MDK

Both facts the protocol rests on, from MDK's source at `v0.22.0` (paths under
`~/.cargo/git/checkouts/mdk-*/6ef5a34/crates/`; first read at `v0.19.0`, confirmed again for #402) and from a test of
this app over a local relay.

**A device reads the messages of a chat whose invitation it has not accepted.**

- `marmot-app/README.md:480-482`: "Incoming welcomes are joined automatically at the MLS/session layer, then projected
  as pending local chats. Clients render accept/decline UI from the group record: accept clears
  `pending_confirmation`; decline publishes a leave, clears the pending flag, and archives the local projection". So
  the inviter's device is a full MLS member of the request from the moment the welcome arrives, and decrypts and stores
  what is sent to it; "pending" is a flag on the device.
- `marmot-app/src/runtime/mod.rs:3463-3471`: `accept_group_invite(account_ref, group_id)` is a method of the runtime,
  callable without the interface. The app's back end already calls it (`acceptGroupInvite` in `docs/groups.md`).
- Test: `a_message_of_the_apps_own_kind_is_read_before_the_chat_is_accepted` in `src-tauri/tests/two_clients.rs`. The
  joiner starts a direct chat; the inviter's chat is a request; the joiner sends a kind-9910 message; the inviter's
  device reads it, with the joiner as sender, while the chat is still a request; then the app accepts it.

**A message of a custom kind is sent and received in such a chat.**

- `marmot-app/src/runtime/mod.rs:3699-3719`: `send_custom_event(account_ref, group_id, kind, tags, content)`. "Custom
  events project into the timeline as standalone rows with the `custom_event` trigger but do not bump the chat-list
  preview or raise push notifications."
- `marmot-app/src/messages/intents.rs:729-758`: the kinds a custom event may not have are MDK's own (`RESERVED_APP_EVENT_KINDS`:
  chat, reactions, edits, deletions, reports, polls, an agent stream's start, group system, push tokens) and the device
  group's. Agent items (1201) and answers (1202) are no longer reserved in v0.22.0. 9910 is
  none of them.
- `storage-sqlite/src/app/chat_list.rs:1308-1331`: only kinds 9 and the poll, a thread message (1111 with a parent) and
  some kind-1210 rows are chat activity, which sets the list's preview and counts as unread. A kind-9910 message does
  neither.
- `marmot-app/src/client/push.rs:1248-1271` (`event_wakes_members`): a custom event wakes no one by push, unless it is
  a thread message (and not an agent's comment under its own item).
- The joiner's side: the joiner created the chat, so it is accepted there and the joiner can send at once, as
  call signals of kind 10 are sent with `send_custom_event` in `src-tauri/tests/calls.rs`.
- The same test proves it: the token arrives, the request's preview is not the token and its unread count stays 0,
  while a chat message of the same request is counted.

**Kind 9910 is free.**

- The Marmot spec's kind registry (`marmot/foundation/registries.md:109-144` at `03f0cff2`, 30 November 2026) does not
  have it; the spec has no range for apps' own inner kinds, and says unknown kinds are not refused
  (`foundation/application-messages.md:81-86`).
- MDK does not reserve it (above). rust-nostr 0.44.8's list of known kinds (`nostr/src/event/kind.rs:71-172`) does not
  name it; the nearest are 9733 to 9735 (zaps, NIP-57).
- This app uses 9911 for its radio address record ([radio-format-v0.md](radio-format-v0.md)), nothing for 9910.
- The old app used 9910 for the same token (`git show 289ad9e:docs/core-interface.md`, "Personal invitations").
- #349 registers it with Marmot. Until then it is ours by use, not by registry.

## 4. The token

- **Made** from 16 bytes of the operating system's random source (`getrandom`, already a dependency), so 128 bits. Written
  as unpadded base64url (RFC 4648 §5): 22 characters, short enough for the QR code to stay easy to scan.
- **Kept** only on the inviter's device that made it, per account, in `invites.json` in the app's data folder, beside
  MDK's folder, as `notification-preferences.json` is (`src-tauri/src/notify/preferences.rs`). Not in MDK, not on a
  relay, not in a backup. Each record: the token, the account, when it was made (Unix seconds), whom it is for (the
  inviter's own note, optional), and its state: `open`, `used` (by which account, in which chat, when) or `off` (when).
  "Expired" is not stored: it is 7 days after "made".
- **Kept whole,** not as a hash, so that the inviter can share the same link again while it is open.
- **A secret in logs.** The card that builds it must never log a full invite link or a token.
- **Never sent to a server.** The part of a URL after the `#` is "dereferenced solely by the user agent" (RFC 3986
  §3.5): browsers leave it out of the request, and link previews fetch the URL without it. Android App Links and iOS universal links
  hand the whole URL, `#` part included, to the app. The page on `on.peoples.chat` must not read `location.hash` or
  run anything that sends it: that is a rule for the page's repository.

## 5. How it travels

1. **The inviter** makes a link: the app makes a token, keeps its record, and shares
   `https://on.peoples.chat/<npub>#<token>` as the profile link is shared today.
2. **The joiner** opens it. The app reads the key and the token, and shows the inviter's profile. Without an account,
   onboarding comes first and the link waits, as other links do (`src/features/lock/OpenedLinks.tsx`).
3. **The joiner's app** starts the direct chat with `start_direct_conversation_with_options`, or reuses the one it has
   (`existing_direct_conversation`), and sends at once, before any message of the joiner's:

   ```
   inner event, kind 9910, tags []
   content: {"v":1,"token":"<22 characters>"}
   ```

   It is sent with MDK's `submit_custom_event`, whose client token survives a restart, so a send cut short goes out
   once after it (`docs/integration/0.19.0.md:126-138` in MDK), or with `send_custom_event`. A token is sent once per chat; opening the same link again opens the chat and sends nothing.
4. **The inviter's device** joins the chat from the welcome: it is a request. MLS brings the kind-9910 message into it.
5. **The inviter's app** checks it ([section 6](#6-acceptance)) and, if it holds, marks the token used, then accepts the
   request with `accept_group_invite`. The chat moves from requests to chats. MDK passes invitation answers to the
   inviter's linked devices (MDK's `CHANGELOG.md`, 0.19.0, "Linked devices resend invitation answers promptly").

A content that is not that JSON, a `v` other than 1, or a token of another form is ignored, and the chat stays a
request.

## 6. Acceptance

The inviter's app accepts the request by itself only when all of these hold:

1. The chat is a request of this account: `pending_confirmation`, not declined, not archived, not blocked.
2. It is a chat of two: two member accounts, the inviter's and one other.
3. The kind-9910 message's sender is that other account, and is the account that sent the welcome
   (`welcomer_account_id_hex`).
4. The token is one of this account's records on this device (compared in constant time), and it is `open`: not used and
   not turned off.
5. It is under 7 days old: the message's time (`timeline_at`) is less than 604 800 seconds after the record was made,
   and not before it. A token sent in time therefore counts when the inviter's app opens later.

Then, in this order: the record becomes `used`, with the joiner's account, the chat and the time, written to the file;
then `accept_group_invite`. If accepting fails (MDK busy, the app closed), the next start finds a `used` record whose
chat is still a request and accepts it, so nothing is accepted twice and nothing is lost.

**When the app checks:** for each kind-9910 message as it arrives while the app runs, and once at start over every
request of the account, for messages that came while it was closed.

**Everything else stays an ordinary request,** with no message to the joiner: a token that is used, turned off, older
than 7 days, of another account or another device, a second token in the same chat, a token in a group, or one from
someone else than the chat's other person. The inviter decides as for any request. A token is used by the first chat
that brings it; a second person with the same link gets a request.

**Turning a link off** sets the record to `off`. A token that arrives later leads to a request. A used link cannot be
turned off: it is spent.

## 7. The token message never shows

| Where | Today, for kind 10 (call signals) | For kind 9910 |
| --- | --- | --- |
| Conversation | `calls::is_call_signal` keeps them out of the window (`src-tauri/src/conversation/window.rs`) | The same filter, extended to 9910, on both sides |
| Chat list preview | MDK leaves custom kinds out (`chat_list.rs:1308-1331`) | The same, by MDK |
| Unread count | The same, by MDK | The same, by MDK; the test asserts it |
| Search | Only kind 9 is searched (`src-tauri/src/search/mod.rs`) | The same |
| Notification and push | A custom event wakes no one by push (`push.rs:1248-1271`) | The same; the card that builds it tests that no local notification shows either, and filters in `src-tauri/src/notify/` if one does |
| Call history | `calls/history.rs` reads only kind 10 | Not concerned |

The request itself may still have notified the inviter ("wants to chat") before the token was read: the welcome comes
first. That notification then opens a chat instead of a request.

## 8. Limits and questions for Brian

Each is answered as far as the facts allow; what needs a decision is a question.

1. **The inviter's app has to run to accept.** Until it does, the inviter's devices show a request.
   - **Answered: only the app, when it runs or opens.** The iPhone's notification extension does not accept. It runs
     MDK with a frozen cursor, which must not move MDK's state past what it did not receive (`docs/notifications.md`,
     "The wake collector"), within an 18-second budget; accepting there would be a change made by a process built to
     collect notifications, and while the app runs the extension cannot open the folder at all
     (`runtimeOwnershipContention`).
   - **Question for Brian:** is it acceptable that the inviter sees "wants to chat" in a notification, and the chat
     accepted only once the app opens? If not, accepting in the extension needs MDK's maintainers first.
2. **Only the device that made the link knows the token.** On the inviter's other devices the chat is a request until
   the first device accepts; MDK then carries the acceptance to them.
   - **Answered for now:** tokens are not synced. If the first device is lost or never opens, the request stays and the
     inviter accepts it by hand.
   - **Question for Brian:** sync open tokens to linked devices later (for example as account small state, after
     #349), or keep them on one device?
3. **The joiner cannot tell a good token from a used one.** The joiner's chat looks the same in both cases.
   - **Recommendation:** the joiner's line is true both ways: "Emil invited you. Say hello." Emil did invite them,
     whether the chat was accepted at once or is a request. No second hidden message, so no new kind and nothing more
     for White Noise to show as unsupported.
   - **Question for Brian:** take the recommendation, or have the inviter's app answer with a second hidden message
     (accepted or not) so that the joiner's app can say which?
4. **A White Noise device of the same profile shows the token message as an "Unsupported" card.** White Noise's apps
   show an unknown inner kind as a card, or on Android probably as the raw content (as found for
   [presence-protocol.md](presence-protocol.md), "Unknown inner kinds in other apps"). This holds for the inviter's
   White Noise devices and for the joiner's own.
   - **Answered:** accepted as a limit; it is one card per invitation, and it shows no secret worth having once the
     token is used. #349 registers kind 9910 with Marmot, after which White Noise can hide it.
   - **Question for Brian:** is the card acceptable until White Noise hides the kind?

## 9. What the next cards need

- The token, its file and its states, in the back end, with commands to make, list, share again and turn off a link.
- `parseLink` reads the `#` token (section 2) and the link opens the profile with the invite.
- The joiner's app sends kind 9910 after starting or reusing the chat (section 5).
- The inviter's app checks and accepts (section 6), live and at start.
- Kind 9910 is filtered as kind 10 is (section 7), with tests for each row of that table.
- The interface: Bring your people, Invite one person, and the joiner's line (the design's `m-invite` and `invite-*`).

**Built in #391** (the back end; no screen): `src-tauri/src/invites/` and `src-tauri/src/commands/invites.rs`.

| What | Where |
| --- | --- |
| The file and its states | `invites/store.rs`: `invites.json` beside MDK's folder, per account; an account's invites go when it is removed |
| The token, the link, the message | `invites/token.rs`: 22 characters of base64url, `{"v":1,"token":…}`, kind 9910 |
| Commands | `makeInvite(scopeId, forName)` answers the invite with its `link`; `invites(scopeId)` the newest first, each `open`, `used`, `off` or `expired`; `turnOffInvite(scopeId, token)` (`inviteSpent` for a used one); `sendInviteToken(scopeId, groupIdHex, token)` after `startDirectConversation`, once per chat (it answers false when the account sent one there before) |
| Accepting | `invites/accept.rs`: the first token message of the chat's other person counts; `invites::follow` checks every request of every account when a runtime opens, then each token message as it arrives, and tells `inviteJoined` (`accountIdHex`, `groupIdHex`, `joinerAccountIdHex`, `forName`). Accepting is tried again for 20 seconds while MDK answers `AccountWorkerBusy`, as it does for a few seconds after a start. The message's time is its `recorded_at` (the sender's signed time), so that a token sent in time counts when the app opens later |
| Hidden | The conversation window leaves kind 9910 out (`conversation/window.rs`); MDK leaves it out of the preview, the unread count and notifications, which `tests/invites.rs` asserts |
| The fake back end | `src/backend/fake/areas/invites.ts`; `backend.inviting.invite(forName)` makes a link of the active account and answers its token, `backend.inviting.join(token, joinerIdHex)` makes somebody join, as the Rust side does when their token arrives, and `backend.inviting.age(token, ms)` ages an invite |

**Built in #394** (the inviter's side of somebody joining; boards 7.1.9 and 7.1.10): `src/features/invites/`.

| What | Where |
| --- | --- |
| Toast and notification | `InviteJoinedNotices.tsx`: on `inviteJoined`, "Mor joined from your invite" as a toast and, on a computer, as a notification ("Say hello."); none while the account's notifications are off, and "Someone" while previews are generic. The joiner is named by the nickname, then whom the invite was for, then their profile on this device |
| Which chats were joined | `joined.ts`: kept on the device (`invites.joinedChats`), from `inviteJoined` (new) and from the used invites `invites(scopeId)` answers when the account's chats open (not new) |
| The list | `chats/ChatRow.tsx`: "Joined from your invite. Say hello." while nothing was written, and "New" until the chat is opened (an unread count goes first) |
| The chat | `JoinedConversation.tsx`: "Mor joined from your invite link" above "Messages and calls here are end-to-end encrypted" at its start; "Hi Mor!" and "You made it" above the field until the account sends anything. The replies are `conversation/composer/QuickReplies.tsx`, for the invited side too (#398) |

**Built in #398** (the joiner's side, section 5; boards 7.2.2 and 7.2.3).

| What | Where |
| --- | --- |
| Reading the link | `parseLink` and `inviteOf` in `src/features/lock/links.ts`: the token of section 2, on the web link only |
| With a profile | `src/features/lock/OpenedLinks.tsx`: once the app is unlocked and the account's scope is open, `joinByInvite` (`src/features/invites/invited.ts`) starts or reuses the direct chat, sends the token with `sendInviteToken`, and opens the chat. A token that cannot be sent leaves a request on the inviter's side; a chat that cannot be started opens the profile and says why. An invite of one of the device's own profiles opens that profile |
| Before a profile | The link goes into the sign-up draft (`invite` in `src/features/onboarding/signUpDraft.ts`), kept over a restart even before anything is submitted. Onboarding opens at the inviter's welcome (`CreateProfile` with `invite`, `InvitedHeader.tsx`) in place of Welcome. After the name, or after signing in with "I already have a profile", the chat opens as above, and the draft lets go of the invite |
| The inviter before an account | `personProfile`, then `refreshProfile`, which asks the runtime's relays when no account is active; the picture through `avatar://localhost/welcome/picture/<address>`, which the back end answers only while no account's scope is open (`src-tauri/src/people/pictures.rs`) |
| The chat | `invitedChats` (`invites.invitedChats` on the device) marks it; `JoinedConversation.tsx` shows "Emil invited you. Say hello." (section 8.3) above the encryption line, and "Hi Emil!" and "I am here" until the account sends anything |

**Built in #392** ("Add someone who is here"): `parseLink` reads the token (`src/features/lock/links.ts`); a scanned code
with one starts the chat, sends the token and opens the chat (`src/features/people/joinInvite.ts`); an opened link with one
goes through `OpenedLinks.tsx` as above (#398); the screen's code holds an invite made with `makeInvite`, shows an open one
again, and makes a new one after `inviteJoined` (`src/features/profile/useHereInvite.ts`).

## 10. Sources

| What | Where |
| --- | --- |
| Brian's answers of 9 December 2026 | GitHub issues #389 and #390, recorded in [invite-links.md](invite-links.md) |
| The old app's personal invitations | `git show 289ad9e:docs/core-interface.md`, "Personal invitations" and "Links" |
| MDK | `marmot-app` v0.22.0, commit `6ef5a348`; files and lines in [section 3](#3-confirmed-in-mdk) |
| The Marmot spec | `marmot-protocol/marmot` at `03f0cff2`: `foundation/registries.md`, `foundation/application-messages.md` |
| rust-nostr | The `nostr` crate 0.44.8, `nostr/src/event/kind.rs` |
| This app | `src/features/lock/links.ts`, `src/features/profile/rules.ts`, `src-tauri/src/calls/mod.rs`, `src-tauri/src/conversation/window.rs`, `src-tauri/src/search/mod.rs`, `src-tauri/src/notify/preferences.rs`, `src-tauri/tests/two_clients.rs` |
| White Noise | No invite links. Unknown kinds: as listed in [presence-protocol.md](presence-protocol.md) |
