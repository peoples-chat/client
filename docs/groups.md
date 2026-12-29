# Groups

`core/crates/domain/src/chats/groups/` has the groups' types and the checks before a change; `core/crates/domain/src/api/groups.rs` the
commands. They are a layer over `marmot-app`, which keeps the groups. Leaving, ending and recovering a group is the area
`group_lifecycle`, see [group-lifecycle.md](group-lifecycle.md). Every change runs in its `performGroupChange`.

| File | What it holds |
| --- | --- |
| `groups/record.rs` | A group and the state of its encryption |
| `groups/state.rs` | Members, and what the account can do |
| `groups/results.rs` | What creating and changing takes and answers. `SendSummary` is of [messages.md](messages.md) |
| `groups/rules.rs` | What is refused before a change reaches MDK |
| `src/features/groups/memberResolution.ts` | For the screens: who was left out, in words; whether declining needs a step down |

The types are named as MarmotKit's records without `Ffi`.

## Commands

They take the scope's id, so one that comes after a switch of accounts fails with `scopeClosed`. They fail with an
`OpenError` (see [subscriptions.md](subscriptions.md)). A group id is hex of any case; a bad one is `InvalidHex`. A
`memberRef` is as in [people.md](people.md); a bad one is `InvalidIdentity`.

| Command | What it does |
| --- | --- |
| `prewarmGroupMemberKeyPackages(scopeId, memberRefs)` | Looks people up before the group is created. Only counts come back |
| `existingDirectConversation(scopeId, memberRef)` | The direct chat that can be used again, or null. `DirectConversationIndexNotReady`: ask again |
| `startDirectConversation(scopeId, memberRef, disappearingMessageSecs)` | The id of the direct chat, which is created when there is none. The seconds (0: messages stay) are for a new one only |
| `createGroup(scopeId, name, memberRefs, options)` | `{ created, memberOutcomes }`. Options: `description`, `initialImage` (base64), `disappearingMessageSecs` |
| `groupConversationSnapshot(scopeId, groupIdHex)` | `{ details: { group, members, mlsState }, managementState }`, all of one moment |
| `groupRoster(scopeId, groupIdHex)` | Only who is in it, with a `rosterRevision` |
| `groupMemberIdsPage(scopeId, groupIdsHex)` | The members' and admins' ids of at most 100 groups (`InvalidGroupMembershipPage`). Fails when one is unknown |
| `inviteMembers(scopeId, groupIdHex, memberRefs, initialAdminRefs)` | `{ invite: { summary, memberOutcomes }, details, managementState }`. The initial admins are some of the members. Who cannot be added is left out (`memberOutcomes`); nobody who can: `summary` is null and nothing changed. Only admins (`NotGroupAdmin`); `UnknownGroup`, `InvalidHex`, `InvalidIdentity`. Somebody in the group already has no new device to add: MDK refuses with `Runtime`, so pickers leave members out |
| `removeMembers(scopeId, groupIdHex, memberRefs)` | `{ summary, details, managementState }`, as the next three |
| `promoteAdmin(scopeId, groupIdHex, memberRef)`, `demoteAdmin(…)`, `selfDemoteAdmin(scopeId, groupIdHex)` | Makes somebody an admin, or no longer one |
| `updateGroupProfile(scopeId, groupIdHex, name, description)` | What is null stays; empty text clears it |
| `updateGroupImage(scopeId, groupIdHex, data, mediaType)`, `clearGroupImage(scopeId, groupIdHex)` | The encrypted picture, from base64 |
| `updateGroupAvatarUrl(scopeId, groupIdHex, url, dim, thumbhash)` | A picture at an HTTPS address without a user name and a fragment; null removes it. MDK takes any host; whether one may be asked is decided when the picture is fetched |
| `acceptGroupInvite(scopeId, groupIdHex)` | Answers with the group. `GroupInviteNotPending`: it was answered already |
| `declineGroupInvite(scopeId, groupIdHex)` | `{ group, summary }`. Leaves the group, also one that was accepted: offer it only for an invitation. The group is archived at once, and `selfMembership` is `left` a moment later. A second one is `LeaveAlreadyRequested` |
| `pendingWelcomeDeliveries(scopeId)` | The invitations still owed to people who were added |

What the user does first brings a suspended runtime back. Reads (the two lookups of people, snapshot, roster, ids, owed
invitations) fail with `runtimeUnavailable`.

There are no events: the windows over the chat list and the conversation follow every change. Read a snapshot again when
the conversation's header changes.

## Members who cannot be added

Creating and inviting go ahead with those who can be added. `memberOutcomes` has everybody who was asked for, in that
order; nobody can be asked about before. When nobody can be added, nothing happens, and `created` or `summary` is null.
That is an answer, not an error.

| Status | Reason for the user (`skippedMembers`) |
| --- | --- |
| `selected` | Added. Not a receipt: see `pendingWelcomeDeliveries` |
| `missingKeyPackage`, `invalidKeyPackage`, `incompatibleKeyPackage`, `missingInboxRoute` | `unreachable`: mark them, and leave them out of the next attempt |
| `obsoleteKeyPackage` | `needsAppUpdate` |
| `incomplete` | `incomplete`: the relays did not answer, it can be tried again |

After people were added without some, show `notAddedNotice`; when nothing happened, the marks and `nothingAddedMessage`. A
new group says why for each, see [new-group.md](new-group.md).

A direct chat is all or nothing: it fails with `MissingKeyPackage` (`reason` `notFound` or `obsoleteOnly`),
`InvalidKeyPackageEvent`, `MissingMemberInboxRoute` or `DirectoryLookupIncomplete`, and nothing was created.

## Rules

- `managementState` says what to offer. The commands check for themselves: `NotGroupAdmin` first, then
  `InvalidIdentity` and `MemberNotInGroup`, then what is wrong with the change itself: `AdminCannotSelfRemove` (remove),
  `AlreadyAdmin` (promote), `NotAdmin` (demote, step down) and `WouldRemoveLastAdmin` (remove, demote, step down). What
  else MDK refuses comes from MDK, such as `GroupCatchingUp`, `GroupCommitPending` and `GroupDisbanding`.
- A change was made also when its `acceptDisposition` is `acceptedPending` or `completionUnknown`: show it as unresolved
  and do not make it again. The same holds when an invite, a removal or a change of admins fails with
  `runtimeUnavailable` or another error of the read after it: read the group again before another attempt.
- Somebody who was made an admin with the invitation may have to step down before declining
  (`AdminCannotSelfRemove`): ask when `declineRequiresStepDown(managementState)`, then `selfDemoteAdmin` and decline.
- A group without a name and with two members is a direct chat.
- Pictures go up as base64, cropped and without metadata, and are shown through the row's `avatarAsset`
  ([people.md](people.md#pictures)). `avatarUrl` and `sourceUrl` are never loaded by the web view.

## Privacy

Every type with names, ids, text or bytes has a `Debug` that shows its name only, and nothing here is logged. A picture's
keys stay in Rust. MDK gets how long two reads took (`record_group_conversation_snapshot_read` and
`record_existing_direct_conversation_read`), as from MarmotKit.

## The fake

Every account has the groups of its eight chats, and is an admin of all but the one it was invited to ("Choir") and "Book
club"; of "Weekend trip" it is the only one. Changes show in the open windows of that account; nobody else sees them, and
`knownPeople` and `groupsWithPerson` stay as they were. Everybody can be added but the last of `fakePeople`:
`backend.setMemberStatus(accountIdHex, status)` says otherwise. `backend.setGroupAdmins(accountIdHex, groupIdHex, adminIds)`
makes the account an admin of the group it is invited to, which it then cannot decline before it steps down.
