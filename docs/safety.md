# Blocks, reports, notices and the diagnostics consent

`core/crates/domain/src/api/safety.rs` has the commands, `core/crates/domain/src/chats/safety/` their types and the two live sources. MDK
keeps all state. Every command about an account takes the scope's id ([subscriptions.md](subscriptions.md)) and fails with
an `OpenError`.

## Blocks

| Command | What it does |
| --- | --- |
| `blockUser(scopeId, userAccountIdHex)`, `unblockUser(…)` | Changes the account's block list, an encrypted Nostr list. No change is no error; nor is blocking oneself, which does nothing |
| `getBlockedUsers(scopeId)`, `isUserBlocked(scopeId, userAccountIdHex)` | What is stored here |
| `openBlockedUsers(scopeId, channel)` | Follows the list: `{ revision, users }`, each replaces the one before |

- `BlockPublicationUncertain`: a relay may have the change. Only the same change again can tell, and MDK refuses others until
  then. Offer "try again", not "undo".
- `BlockListUnavailable`: the list on the relays could not be read, so nothing was changed. MDK never publishes over a list it
  has not read.
- When the subscription ends or fails, keep the last list: somebody known to be blocked must not show meanwhile.
- What a blocked person wrote the core leaves out of the conversation window, the search, `timelineMessages`, `timelineMessage` and the gallery,
  radio rows too, and an answer to them has no preview of their words (`core/crates/domain/src/conversation/withheld.rs`). An
  open window is sent again when the list changes. MDK leaves them out of its own rows already.

## Reports

| Command | What it does |
| --- | --- |
| `reportMessage(scopeId, groupIdHex, messageIdHex, reason, explanation)` | Reports a message inside its group. All members can read it. Not for a direct chat |
| `contentReports(scopeId, groupIdHex, messageIdHex, after, limit)` | The group's reports, or those of one message. White Noise asks for 100 |
| `reportedMessage(scopeId, groupIdHex, messageIdHex)` | The message as it is stored here, or null |
| `dismissReports(scopeId, groupIdHex, reportIdsHex, explanation)` | 1 to 100 reports, by an admin. They stay listed, as `dismissed` |
| `reportDismissals(scopeId, groupIdHex, reportIdHex, after, limit)` | Who dismissed a report. Several admins can; none of them wins |
| `moderationReportingAvailable()` | Whether there is a moderation team |
| `submitModerationReport(scopeId, reportedPubkey, reason, explanation, origin)` | Reports a person privately to it: no chat, no message, no relay is named |

- Limits outside 1 to 100 are brought inside. `after` is the `nextCursor` of the page before.
- MDK has no code of its own for a report of a message that is not there, or a dismissal by somebody who is no admin:
  `Runtime`.
- The 1,000 characters an explanation may have are the sheet's rule in White Noise. MDK cuts only the team's.
- `acceptedPending` and `completionUnknown` are no failures. MDK tries again by itself; never submit again for that.
- "Block and report" is `blockUser`, then, once the person is blocked, `submitModerationReport` with `other`, no explanation
  and `blockAndReport`.
- **There is no team yet.** Who reads the reports, and with which key, is Brian's to decide. It takes a label namespace in
  `runtime/deployment.rs` and a `ModerationReportConfig` in `runtime/config.rs`; until then the command answers
  `ModerationReportingNotConfigured`.

## Notices

| Command | What it does |
| --- | --- |
| `historyNotices(scopeId)` | "History may be incomplete", oldest first |
| `dismissHistoryNotice(scopeId, noticeId)` | False when the id is no longer current: read again. A malformed id is `InvalidHex` |
| `accountRecoveryStatus(scopeId)` | What MDK fetches at this moment, and the notices |
| `openRecoveryStatus(scopeId, channel)` | Follows both |

- **The user must be able to dismiss every notice.** Until then the account's place on the relays does not move on. Never
  dismiss one for the user, and never store an id.
- MDK fetches for a moment all the time. `openRecoveryStatus` shows a chat, or the inbox, as catching up only after two
  seconds without a break, and stops at once. Notices come without a wait. When a read fails, the last status stays.
- Sends and group changes that MDK dropped after their call had returned are the event `groupNoticeRaised`
  ([group-lifecycle.md](group-lifecycle.md)). MDK can tell one more than once: show each id once (White Noise remembers the last 64).

## The diagnostics consent

`usageDiagnosticsSettings()`, `setUsageDiagnosticsConsent(enabled)` and `usageDiagnosticsStatus()` are the device's, not an
account's. `acceptanceRequired` with an empty `policyRevision` was never asked; with another one, what is shared changed.
This app has no destination and no exporter, whatever was answered (`runtime/deployment.rs`).

So the front end offers none of it (#1021): no "Help improve peoples.chat" question over the chats (White Noise's
`DiagnosticsConsentSheet.swift`) and no Settings > Diagnostics & Improvements page (`DiagnosticsAndImprovementsView.swift`).
Nothing calls `usageDiagnosticsSettings()` or `setUsageDiagnosticsConsent()`; the commands and MDK's stored answer stay,
off unless a device once said yes, for when there is a collection service of our own. Developer tools still read
`usageDiagnosticsStatus()`, which says that no exporter is configured. `no_exporter_has_a_destination` in
`runtime/deployment.rs` keeps both endpoints `None`.

The fake starts as a device that answered (`declined`); `/?diagnostics=ask` or `setDiagnosticsConsent("acceptanceRequired")`
makes it a new install's, which `tests/browser/no-diagnostics.spec.ts` uses to show that nothing is asked.

## Screens

`src/features/safety/` shows all of this, as White Noise does (iOS `Settings/BlockUserSection.swift`, `BlockedUsersView.swift`,
`Group/GroupModerationView.swift`, `Core/HistoryNotices.swift`; Mac `Features/Safety/`).

| What | Where | Host |
| --- | --- | --- |
| The block list of a scope | `blockList.ts`: `useBlockList(scopeId)`, one per scope, shared by every screen | - |
| Block or Unblock one person | `BlockUserSection` (`Block.tsx`) | The profile sheet |
| The blocked people | `BlockedUsersPage` | Settings, "Blocked" |
| Report and Block in a message's menu | `useSafety(…)`: `extraActions` for `useActing`, and `layer` | The conversation, when it is put together |
| A group's reports | `ModerationSection` opens `GroupReportsSheet` (`GroupReports.tsx`) | Group details, for admins |
| "History may be incomplete" | `AccountHistoryNotices` | The chat list |

- One change at a time. While a change is uncertain only Retry is offered, and it makes the same change again.
- Block and Report blocks first and reports (`other`, no explanation, `blockAndReport`) only once the block is confirmed; a
  Retry that confirms it sends the report then. Blocking is offered without a team; Block and Report is not.
- A message is reported to its group only in a group, and to the team only when there is one; never one's own, a deleted one
  or one on its way. When the group has the report and the copy to the team failed, the form stays as it was and the next
  submit sends only the copy. An explanation is cut at 1,000 characters.
- Reports are read 100 at a time; dismissed ones are not shown. Only active admins see them (`canReviewReports`). Delete
  asks first; Dismiss does not. An outcome that is not `published` keeps the report's buttons off until a read says more.
- The account's notices are shown under the chat list's search until the user dismisses them. A group's notices belong to
  its recovery card (#233).

## In tests

`setBlockedUsers`, `receiveReport`, `setModerationReporting` and `setRecoveryStatus` of the fake
(`src/backend/fake/safety.ts`). The screens: `tests/browser/safety/` (its address says what is seeded) and `safety.spec.ts`.
