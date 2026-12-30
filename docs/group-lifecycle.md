# Leaving, ending and recovering a group

`core/crates/domain/src/api/group_lifecycle.rs` has the commands, `core/crates/domain/src/chats/groups/lifecycle/` their types, checks and
events. What the screens decide with is in `src/features/groups/lifecycle/`. They take the scope's id and fail as those in
[groups.md](groups.md) do.

| File | What it holds |
| --- | --- |
| `groups/lifecycle/mod.rs` | Deliveries, changes that were given up, pending changes, recovery, quarantine |
| `groups/lifecycle/rules.rs` | What is refused before MDK: a leave, and what names a rejoin |
| `groups/lifecycle/events.rs` | Which of MDK's events the front end is told |
| `features/groups/lifecycle/advisory.ts` | Ask, acknowledge, try again |
| `features/groups/lifecycle/disband.ts`, `endGroup.ts` | What can be offered for ending a group; doing it |
| `features/groups/lifecycle/leave.ts` | What can be offered for leaving; the leave; one that cannot finish |
| `features/groups/lifecycle/notices.ts` | The words for changes that were not made; telling each once (`createGroupNotices`) |
| `app/GroupNotices.tsx` | The listener: mounted with the chats, for the active account's scope |

## Screens

| File | Where | What it shows |
| --- | --- | --- |
| `LeaveSection.tsx`, `useLeaveFlow.ts` | Foot of the group's details | Where ending the group stands; a leave that cannot finish; Leave (or Remove From This Device); End Group; why either is not possible |
| `AdminHandoffSheet.tsx` | From Leave, for the only admin | Who takes over. Make Admin & Leave promotes, then leaves, with one advisory question for both |
| `BlockedLeaveNotice.tsx` | Details and conversation | A leave that cannot finish, and MDK's Cancel on this device |
| `GroupStatusCard.tsx`, `useGroupRecovery.ts` | Above an open conversation | The group ending or ended; syncing that stopped (Retry); relays that refused a change (Dismiss); recovery that failed, invitations retried or lost; offers to rejoin, each reviewed in a sheet that says who invites |
| `QuarantinedGroupsPage.tsx` | Settings, Quarantined Groups | The groups that could not be opened, why, and Retry Recovery (not for a failed rewind) |
| `presentation.ts` | | The words: how a dialog names the chat, refusals, quarantine reasons |

Leave is pressed, then the group is read again: a pending leave reads again, the only admin with somebody to promote
gets the hand-over, one alone gets the deletion, and the rest an alert with the reason. A finished leave closes the
details; a deletion also closes the chat. Neither says more: the list follows the group. Nothing here deletes without
asking.

## Commands

| Command | What it does |
| --- | --- |
| `leaveGroup(scopeId, groupIdHex)` | Asks to leave. `LeaveAlreadyRequested`, then `AdminCannotSelfRemove`, then `MemberNotInGroup`, then what MDK refuses, such as `WouldRemoveLastAdmin` |
| `cancelLeave(scopeId, groupIdHex)` | Takes back a leave that cannot finish, on this device. `LeaveNotBlocked` otherwise |
| `deleteGroupLocal(scopeId, groupIdHex)` | Removes messages and row here, without leaving. False: there was nothing |
| `forgetGroupLocal(scopeId, groupIdHex)` | Removes all of it here, also what it needs to take part. Only a later invitation brings it back. False: it was forgotten already |
| `enableGroupDisbanding(scopeId, groupIdHex)` | Makes the group one that can be ended. For admins |
| `disbandGroup(scopeId, groupIdHex)` | Ends it for everybody. For admins. The answer is a request: the group's state says when it has ended |
| `acknowledgeDisbandFailure(scopeId, groupIdHex)` | Removes a request that failed. False: there was none |
| `acknowledgeGroupCatchingUp(scopeId, groupIdHex)` | After `GroupCatchingUp`: admits one attempt |
| `acknowledgeGroupCommitUndelivered(scopeId, groupIdHex)` | After `GroupCommitUndelivered`: admits one attempt, and dismisses the relays' refusals for good |
| `groupCommitDelivery(scopeId, groupIdHex)` | The change not every relay has, or null |
| `groupPendingCommit(scopeId, groupIdHex)` | The change that is not confirmed, or null |
| `groupChangesNotDelivered(scopeId, groupIdHex)` | Those that were given up, oldest first |
| `acknowledgeChangeNotDelivered(scopeId, groupIdHex, commitIdHex)` | Removes one of them, once it was seen |
| `groupRecoveryStatus(scopeId, groupIdHex)` | What went wrong with being in step, and the offers to rejoin |
| `confirmGroupRejoin(scopeId, welcomeIdHex, localStateToken)` | Replaces this device's copy. Takes the offer exactly as it was shown |
| `declineGroupRejoin(scopeId, welcomeIdHex)` | |
| `quarantinedGroups(scopeId)` | The groups that could not be opened. They are in no chat list |
| `retryHydrateQuarantinedGroup(scopeId, groupIdHex)` | True: it is a chat again. `UnknownGroup`: not one of them |

A group whose syncing stopped (`mlsState.convergenceParked`) gets another attempt from `retryGroupConvergence`
([mutations.md](mutations.md)). What the user does brings a suspended runtime back; the reads (`groupCommitDelivery`,
`groupPendingCommit`, `groupChangesNotDelivered`, `groupRecoveryStatus`, `quarantinedGroups`) do not.

No event says that a change arrived: ask again while `groupCommitDelivery` or `groupPendingCommit` is shown.

Close a group's windows before it is deleted or forgotten, and clear what keeps its media.

## Events

| Event | Payload | When |
| --- | --- | --- |
| `groupNoticeRaised` | `{ accountIdHex, groupIdHex, notice }` | A change was not made, or a group is out of step until the app starts again. Of any account |
| `groupStateUpdated` | `{ accountIdHex, groupIdHex }` | Read the recovery status and the group again. Also when syncing stops or goes on |

A `notice` is `intentRefused`, `changeNotDelivered`, `changeSuperseded` or `rewindRestoreFailed`. `noticeText` gives its
words, null when nothing was lost, and `NoticeAnnouncements` says whether it was told already. What happened before
anybody listened: `retainedNotice` (of `groupChangesNotDelivered`) and `rewindRestoreNotices` (of `quarantinedGroups`).

`GroupNotices` (in `src/app/`, shown with the chats) tells them, as White Noise's `AppState` does:

- A notice of an account that is on this device and signed in is a warning toast: 6 seconds, 8 for a restart. Each once
  a session (`NoticeAnnouncements`); a `changeSuperseded` that was `reissued` is not told.
- A `changeNotDelivered` is acknowledged once shown, so that MDK forgets it. Commands take the active account's scope:
  another account's change is told but left, and acknowledged without a second toast when that account's scope reads it.
- When a scope opens, the groups of `quarantinedGroups` that only a restart restores are told. Once a launch for each
  account, every chat (`chatListIds` of the chats, archived and left views) is asked for `groupChangesNotDelivered`, and
  the newest is told: one toast at a time, and the next shows at a later launch. A scan with a failed read goes again
  with the next scope.

## Rules

- Every change of a group runs in `performGroupChange`. After `GroupCatchingUp` or `GroupCommitUndelivered` it asks (the
  `AdvisoryPrompter`, which a screen shows), acknowledges and tries again, once for each of the two. Whoever is not asked
  has not agreed. An action of several changes hands in the same `consents`, and the user is asked once.
- Choosing to wait throws `GroupChangeAdvisoryDeclined`: show its note, not an error. Leaving and messages are never
  refused this way; stepping down before a leave is.
- A leave that failed may have been recorded: `leaveChat` reads the group before it says so. When every relay refused it,
  MDK records it but its snapshot does not show `leaveRequestPending`: only another `leaveGroup` says
  `LeaveAlreadyRequested`.
- Leaving or deleting here is offered, never both (`destructiveAction`): a member who deletes a chat leaves the others
  writing to nobody. An ending group offers neither, and one that has ended the deletion.
- `leaveGuidance` says nothing about a group that is ending or has ended: there is no leave to explain. Give it, and
  `destructiveActionFor`, the lifecycle of `GroupEnding.reconciled(state)`, so that an accepted request counts at once.
- `GroupEnding` makes a group one that can be ended first when it has to be. After MDK accepted, show `reconciled(state)`
  until the group's own state has the request (`snapshotDidChange`). A screen follows it with `subscribe` and `current`;
  `onEndingChanged` tells the rest of the app to hold its own changes until the run and the reading after it are done.
- Show an offer to rejoin with who invites. A newer copy alone is no reason to trust it. After an error read the status
  again before another decision.
- A quarantine of `rewindRestoreFailed` has no retry: the next start of the app restores the group.

## Privacy

Types with ids, addresses or tokens have a `Debug` that shows their name only, and nothing here is logged. MDK's tags
(`intentKind`, `reason`, `kind`, `outcome`) choose words and are never shown.

## The fake

`backend.setGroupLifecycle(accountIdHex, groupIdHex, change)` says where a group stands and emits `groupStateUpdated`;
`setQuarantinedGroups(accountIdHex, groups)` which could not be opened, and whether a retry opens one (`recovers`). A group
that is ending ends when a test says so. Advisory refusals come as from MDK: while `catchingUp` is set, or `delivery` has
a refused relay or one owed for two minutes, every change of the group but a leave answers `GroupCatchingUp` or
`GroupCommitUndelivered`, after the admin check; each acknowledgement admits one attempt. For one refusal alone:
`backend.fail("updateGroupProfile", { code: "GroupCatchingUp", groupIdHex })`.
