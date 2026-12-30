# Spike #418: group links under the one-time rule

How a group link works with the one-time invite of the P0 cards, and what the invited person can be shown (UI spec U18,
invite links task 19). No app code ships from this card. The protocol is section 11 of
[`docs/invite-protocol.md`](../invite-protocol.md); section numbers below ("section 6", "11.3") are that document's.

**In short**

- **There is no group link in the protocol, MDK or White Noise.** Only an active admin may add someone, and the Marmot
  spec has no external join and no join request: a request for an admin-gated change "is an application payload or
  feature-owned request flow" (below). So a group link has to be what the one-time invite already is: a token that
  reaches an admin's device in a direct chat, and that device then adds the person with `invite_members`.
- **The reading the card asks about holds, and this note proposes it:** a one-time group invite (one person, once, 7
  days, can be turned off) adds that person without asking; a group link that never ends leads to a request, "Mor asks
  to join Familien", that the admin approves. "Approve each person first" on board 7.7.5 is then not a switch: it is
  what tells the two apart.
- **The link is the admin's:** `https://on.peoples.chat/<admin's npub>#g.<token>`. The token names the group only on
  the device that made it. The link carries no group id, name or picture; `g.` only says it is for a group.
- **Before being added, the invited person can be shown the admin's public profile and the words "a group", and
  nothing else.** Board 7.2.5 (group name and faces) cannot be shown then. It can be shown after: once the admin's
  device has added the person, MDK's welcome brings the name, picture and members, and today's invitation ("Emil
  invited you to Familien", Accept and Decline) is 7.2.5 at the moment it becomes true.
- **The limits stay:** the admin's app has to run; only the device that made the link knows its token, so another
  admin can neither approve nor turn it off; the link dies when its admin leaves or stops being an admin; each person
  who joins also has a direct chat with that admin.
- **Six build cards** (section 6), all after Brian brings group links into scope and answers section 5.

## Sources

| What | Where |
| --- | --- |
| The card | `.factory/issue.md` (#418). The UI spec it names, `docs/ui-review/peoples-chat-ui-spec.md` (U18), and boards 7.7.5 and 7.2.5 are not in this repository or in `~/factory/design/project/`; the card's description of them is used, and the card wins where they differ |
| The one-time invite | [`docs/invite-protocol.md`](../invite-protocol.md) (#390), as built in #391, #392, #394 and #398 (its section 9): `core/crates/domain/src/chats/invites/` (`accept.rs`, `store.rs`, `token.rs`) |
| Brian's decisions | [`docs/invite-links.md`](../invite-links.md): decision 7 (the page shows nothing that isn't public, so not a group's name or picture; the admin's app adds the person) and the answers of 9 December 2026 (only a one-time link skips the request) |
| Scope | [`docs/scope.md`](../scope.md) (invite links brought in on 9 December 2026; group links stay in the "Later" row of [`invite-links.md`](../invite-links.md)); [`docs/ui-decisions.md`](../ui-decisions.md) 11 and 72 (no Group link row) |
| Adding today | `invite_members` in `core/crates/domain/src/api/groups.rs` (admins only, `rules::ensure_group_admin`); the invitation `src/features/groups/requests/Invitation.tsx` ("{name} invited you to {group}", `src/i18n/en/newGroup.ts`); the member rows "{actor} added {subject}" (`src/i18n/en/chats.ts`) |
| The Marmot spec | `marmot-protocol/marmot` at `487afcd1` (9 December 2026): `protocol-core/group-messaging.md:42-64`, `protocol-core/joining.md:101-105`, `app-components/admin-policy-v1.md:100-102` and `159-163` |
| MDK | `marmot-app` v0.22.0 (tag `v0.22.0`, `6ef5a34`, the version in `src-tauri/Cargo.lock`), under `~/.cargo/git/checkouts/mdk-*/6ef5a34/crates/marmot-app/`: `README.md:417-433` (creating and inviting), `467-478` (leaving), `480-491` (welcomes and their delivery), `580-584` (custom events to listed members), `700-724` (app components) |
| White Noise | No group links and no invite links; a group is joined only by an admin's Add, shown as an invitation with Accept and Decline |

## 1. What the protocol and MDK allow

**Only an admin adds.** The spec: "Non-admin members MUST NOT commit anything except the narrow flows the spec explicitly
allows" (a self-update, a SelfRemove, an account adding its own devices), and "All other Commits from non-admins are
invalid" (`group-messaging.md:47-58`). Inviting a new member is one of the operations that "require an active admin to
commit" (`admin-policy-v1.md:100-102`). The person added checks it too: a Welcome is rejected "unless the author is
authorized to add" (`joining.md:101-105`). The app's `invite_members` refuses a non-admin before MDK does.

**No way in from outside.** "Adopted v1 defines no non-admin `new_member_commit` External Commit path"
(`group-messaging.md:60`), and a non-admin may propose nothing but its own removal: "A request for an admin-gated
group-state change is an application payload or feature-owned request flow, not a standalone MLS proposal"
(`group-messaging.md:62-64`). That is the room this note uses: the token is an application payload, in a direct chat,
and the admin's device makes the change.

**Nothing shared among admins only.** App components live in the group's context and "reach newly invited members in
their Welcome" (`README.md:700-724`): every member reads them. `submit_custom_event_to_members` refuses to send when the
group has a member it does not list (`README.md:580-584`), so it cannot reach the admins of a group with other members.
The account's device-group state is one account's. A token therefore stays on the device that made it, as in section 4.

**An admin's leaving.** An admin is refused a Leave until it steps down, and "a last admin first makes another member an
admin" (`README.md:467-473`); when every admin is gone, membership changes are "permanently frozen"
(`admin-policy-v1.md:159-163`). Section 11.5 makes a link die with its admin's role.

**Welcomes.** The added person's device joins at once and shows a pending chat with accept and decline
(`README.md:480-482`), with the group's name, description, picture, members and the welcome's author
(`welcomer_account_id_hex`). A Welcome that could not be delivered is retried by the adding device
(`WelcomeDeliveryPending`, `pending_welcome_deliveries`, `README.md:484-491`).

## 2. The reading for Brian

The card's reading, which this note recommends, follows Brian's rule of 9 December 2026 as it stands for people:

| | One-time group invite | Group link |
| --- | --- | --- |
| For | One person, once | Anyone, any number of times |
| Lasts | 7 days from when it was made | Until turned off |
| What the admin's device does | Adds the person, without asking | Shows "Mor asks to join Familien" with Approve and Decline; Approve adds |
| Like | The invite link (#390) | The profile link: it leads to a request |
| Turned off | By the admin who made it, while open | By the admin who made it, at any time |

So the admin's sheet of board 7.7.5 offers two things, "Invite one person" and "Group link", and has no "Approve each
person first" switch: approving is what a group link is, and a link that skips approval is one-time.

If Brian prefers a group link that adds everyone without asking, that is a change of the 9 December rule, and the
protocol below still works: its 11.4 then adds where it now records a request.

## 3. What the invited person sees

**Before being added**, the joiner's app knows the admin's key from the link and the admin's public profile from relays.
It does not know the group: the link holds no group id, and the token means nothing on any other device (decision 7
keeps the name and picture off the page; the same holds in the app, since a link travels through other apps and anyone
who sees it would see what it carries).

| Where | What it shows |
| --- | --- |
| The page on `on.peoples.chat`, without the app | The admin's public profile, as for any link of that admin. The `#` part never reaches it (section 4) |
| Opening the link without a profile | Onboarding at the admin's welcome (`InvitedHeader.tsx`, #398), with "Emil invited you to a group" in place of "Emil invited you" |
| Opening it with a profile | The direct chat with Emil, which the app starts or reuses and sends the token in (11.2). At its start, where #398 puts "Emil invited you. Say hello.", the line "Emil invited you to a group. You'll see it here once Emil adds you." |
| Nothing else | No group name, picture, member faces or member count; no "Join" button. The line is true both for a one-time invite and for a group link, and both for a token that holds and one that does not, as section 8.3 recommends for people |

**After being added**, MDK's welcome arrives and the group is a pending chat with everything a member sees. The app
shows today's invitation (`Invitation.tsx`, White Noise's behaviour): "Emil invited you to Familien · 4 members", with
Accept and Decline. This is board 7.2.5, at the first moment it can be true. The joiner's app may add one line to it,
"From Emil's link", when the welcome's author is an admin whose group link this device opened (kept on the device, as
`invitedChats` is for #398). Accepting opens the group; the members see "Emil added Mor".

**If nothing happens** (a used or turned-off token, the admin no longer an admin, a declined request, the admin's app
never opens), the joiner keeps the chat with Emil and the waiting line, and is told nothing more, as in section 6. They
can write to Emil there.

**With White Noise**, the joiner taps "Open in White Noise" on the page and opens Emil's profile: White Noise sends no
token, so Emil sees an ordinary request and adds them by hand with Add members.

## 4. Answers to the card's points

| The card asks | Answer |
| --- | --- |
| How a token names a group on the admin's device | The invite's record in `invites.json` gets the group's id and whether it is one-time or a group link (11.1). The link and the message stay as they are, but for `g.` |
| What a second admin's device does | Another device of the same account: shows the direct chat as an ordinary request until the first device has acted; MDK then brings the Add and the accepted chat. Another admin's account: nothing, since the link names the first admin; it sees "Emil added Mor" afterwards, and cannot approve or turn the link off (11.6) |
| What happens while no admin is online | The direct chat and its token wait on relays; the joiner sees the waiting line. When the admin's app opens, it checks every direct chat with a token message (11.3), and a one-time token sent within its 7 days still counts. The Welcome is then retried by MDK until delivered |
| How a link is turned off | By its admin on the device that made it, at any time (a used one-time invite is spent). Every link of a group dies when its admin stops being an admin of it, leaves it, the group ends or the account is removed (11.5) |
| What the invited person sees | Section 3 |
| The build cards | Section 6 |

## 5. Questions for Brian

1. **The reading** (section 2): a one-time group invite adds without asking, a group link leads to a request that the
   admin approves, and 7.7.5 has no approval switch. Confirm or change.
2. **The direct chat with the admin.** The token has to travel in a direct chat, so each joiner has one with the admin.
   **Recommendation:** the admin's app accepts it together with the Add (or the Approve), since the admin invited that
   person; otherwise every member who joined would leave a "Wants to chat with you" request behind. Alternative: leave
   it a request.
3. **Joining once added.** **Recommendation:** the invitation with Accept and Decline, as White Noise does and as today,
   since it is the first moment the person sees the group's name and members. Alternative: the joiner's app accepts a
   welcome from the admin whose link it opened, by itself.
4. **"a group" in the link.** `#g.<token>` lets the joiner's app say "invited you to a group"; it says no more than
   that, and an app of today reads it as a profile link (a request). Without it, the joiner sees "Emil invited you. Say
   hello." until the invitation comes. **Recommendation:** the marker.
5. **One device per link** (as section 8.2 for people). Only the device that made a group link sees its requests and
   can turn it off. Accept for now, with syncing open links to the account's other devices as a later card?
6. **Scope.** Group links are under "Later" ([`invite-links.md`](../invite-links.md)) and decisions 11 and 72 keep the
   Group link row out. The cards below wait for Brian to bring them in.

## 6. Proposed build cards

Sizes S, M and L, as spike #474 gives them: S a small card, M a card of the size of #391 or #398, L larger than those.

| # | Card | Size | Depends on |
| --- | --- | --- | --- |
| 1 | **Back end: group invites.** `group_id_hex` and `once`/`link` on a record (11.1); commands to make, list and turn off a group's invites; a group's records end with the admin's role (11.5); `store_tests.rs`, `command_tests.rs` | M | Questions 1 and 6 |
| 2 | **Back end: the admin's device adds.** The rules of 11.3 for any direct chat of two, not only a request; a one-time token adds with `invite_members` and accepts the chat (question 2); a group link's token records a join request, with `groupJoinRequest`, `approveJoinRequest` and `declineJoinRequest`; the check at start over every direct chat with a token message; a failed Add tried again at the next start; tests in `accept_tests.rs` and `core/crates/domain/tests/two_clients.rs` (added, refused for each rule of 11.3, a request approved, an offline admin, a link of an admin who stepped down) | L | 1, question 2 |
| 3 | **Joiner: opening a group link.** `parseLink` and `inviteOf` read `#g.<token>`; `OpenedLinks.tsx` and the sign-up draft carry it as #398 does; the waiting line and the onboarding header (section 3); the device keeps which admins' group links it opened, and the invitation says "From Emil's link"; the fake back end; screenshots at both widths, light and dark | M | 1, questions 3 and 4 |
| 4 | **Admin: the Group link sheet.** The Group link row in group details (board 7.7.5 as corrected in section 2: "Invite one person" and "Group link", Share, Copy, QR code, Turn off; no approval switch); only for admins; `docs/ui-decisions.md` 11 and 72 updated; screenshots | M | 1, question 1 |
| 5 | **Admin: join requests.** "Mor asks to join Familien" with Approve and Decline, in the group and among the chat list's requests, on the device that made the link; "Mor joined Familien from your link" as #394's toast; screenshots | M | 2, 4 |
| 6 | **End to end.** Two clients: a one-time group invite adds; a group link's request is approved; a turned-off link and a link of an admin who left lead to an ordinary request; nothing of a token in the logs. `docs/groups.md` and [`invite-links.md`](../invite-links.md) updated | S | 2 to 5 |

The page on `on.peoples.chat` needs no change: it shows the admin's profile and never sees the `#` part.

## 7. Not done here

- No code, no screens: this card writes the answer down.
- Boards 7.7.5 and 7.2.5 were not seen; section 3 follows the card's description of them.
- Relay retention: how long relays keep the direct chat's Welcome and the token while the admin's app is closed was not
  measured. Past it, the joiner's attempt is lost and they open the link again.
