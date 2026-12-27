// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/GroupChangeAdvisory.swift, GroupDisband.swift, BlockedLeave.swift and
// ChatDestructiveActions.swift, and whitenoise-ios/whitenoise-ios/Core/GroupChangeNotice.swift
// Leaving, disbanding and recovering a group.
export const groupLifecycle = {
  "catching-up-title": "This chat may be out of date",
  "catching-up-message":
    "This device may not have the group's latest changes yet. Changing the group now could split it for everyone. Wait for it to sync, or continue anyway?",
  "catching-up-invite": "This device may not have the group's latest changes yet. Inviting now could split the group for everyone and leave the people you invite with a request that no longer works. Wait for it to sync, or continue anyway?",
  "catching-up-declined": "Group not changed. Try again once this chat has synced.",
  "undelivered-title": "Last group change not delivered",
  "undelivered-message": "The group's last change hasn't reached all of its servers yet. Members who use only those servers may not be able to follow this change. Wait, or continue anyway?",
  "undelivered-declined": "Group not changed. Try again once the last change has reached every server.",

  "end-title": "End this group?",
  "end-message":
    "Everyone will be removed and the group will be permanently disbanded. No one will be able to send new messages. This can't be undone.",
  "end-update-required": {
    one: "{count} member must update peoples.chat before you can end this group.",
    other: "{count} members must update peoples.chat before you can end this group.",
  },
  "end-not-ready": "Group ending isn't ready yet. Try again.",
  "end-not-now": "This group can't be ended right now.",
  "end-failed": "Couldn't end group",
  "end-dismiss-failed": "Couldn't dismiss group status",
  "end-no-longer-admin": "The group wasn't ended because you're no longer an admin.",
  "end-no-longer-member": "The group wasn't ended because you're no longer a member.",
  ending: "Ending",
  "ending-notice": "This group is ending. New messages are disabled.",
  ended: "Group ended",
  "ended-notice": "This group has ended. New messages are disabled.",

  "blocked-title": "Can't leave: you're the only admin",
  "blocked-detail": "Cancel leaving to keep using this chat, then make another member an admin before you leave.",
  "blocked-cancel": "Cancel leaving",
  "cancel-done": "You're still in this group",
  "cancel-failed": "Couldn't cancel leaving",
  "cancel-not-blocked": "This leave is no longer blocked.",
  "leave-pending": "Your leave request is pending. This chat will update when the group commits it.",
  "leave-last-admin": "You're the only admin, and there's no one here who can take over. Invite someone before you leave.",
  "leave-unavailable": "Leaving isn't available for this chat right now.",
  "leave-handoff": "You're the only admin. You'll pick who takes over before you leave.",
  "leave-delete-instead":
    "You're the only one left in this chat, so there's no one to hand admin to. Remove it from this device to close it out.",

  "notice-review": "Review group changes",
  "notice-already-done": "Another group update replaced your change. Check the current chat details.",
  "notice-not-member": "A group change could not be kept because you are no longer a member of that chat.",
  "notice-invite-superseded": "A group invite was replaced. Check the chat members before inviting again.",
  "notice-removal-superseded": "A member removal was superseded. Check the chat members before trying again.",
  "notice-update-superseded": "A group update was superseded. Check the current chat details before trying again.",
  "notice-restart": "Restart peoples.chat",
  "notice-restart-message": "A chat couldn't return to its latest state. Restart the app to restore it.",
  "notice-invite": "Invite not sent",
  "notice-remove": "Member not removed",
  "notice-details": "Group details not updated",
  "notice-leave": "Couldn't leave group",
  "notice-end": "Couldn't end the group",
  "notice-message": "Message not sent",
  "notice-other": "Group change not made",
  "notice-reason-admin": "You're no longer an admin of this group.",
  "notice-reason-member": "You're no longer a member of this group.",
  "notice-reason-not-delivered": "It didn't reach any of the group's servers. Check your connection, then try again.",
  "notice-reason-refused": "The group's servers refused it. Check the chat, then try again.",
  "notice-reason-changed": "The group changed while this was waiting to send. Check the chat, then try again.",

  // whitenoise-mac/whitenoise-mac/Core/ChatDestructiveActions.swift, Views/GroupDetails/GroupDetailsLeaveSection.swift
  "leave-group": "Leave group",
  "leave-chat": "Leave chat",
  leaving: "Leaving...",
  "leave-title-named": "Leave “{name}”?",
  "leave-title-group": "Leave this group?",
  "leave-title-direct": "Leave your chat with {name}?",
  "leave-title-chat": "Leave this chat?",
  "leave-message-group": "You will no longer receive messages from this group on this profile.",
  "leave-message-group-demote": "You'll step down as admin first, then stop receiving messages from this group.",
  "leave-message-chat": "You will no longer receive messages from this chat on this profile.",
  "leave-message-chat-demote": "You'll step down as admin first, then stop receiving messages from this chat.",
  "leave-failed": "Couldn't leave chat",
  "try-again": "Try again.",
  "remove-local": "Remove from this device",
  removing: "Removing...",
  "remove-local-help": "Delete this chat on this device without notifying the group",
  "delete-title-named": "Delete “{name}” from this device?",
  "delete-title-direct": "Delete your chat with {name} from this device?",
  "delete-title-other": "Remove this chat from this device?",
  "delete-message-active":
    "This deletes the local copy only. Other members are not notified, and you can be re-added later.",
  "delete-message-ended": "Deletes this chat's local history from this device.",
  "delete-failed": "Couldn't delete chat",
  ok: "OK",

  // whitenoise-mac/whitenoise-mac/Views/ChatAdminHandoffSheet.swift
  "handoff-title": "Choose a new admin",
  "handoff-named": "You're the only admin of “{name}”. Pick who takes over, and you'll leave once they're admin.",
  "handoff-other": "You're the only admin of this chat. Pick who takes over, and you'll leave once they're admin.",
  // White Noise says "Make Admin & Leave"; the design's 5.3.23 says "Leave group" (#1059).
  "handoff-confirm": "Leave group",
  "handoff-failed": "Couldn't hand over admin",

  // whitenoise-mac/whitenoise-mac/Views/GroupDetails/GroupDisbandStatusSection.swift and GroupDetailsLeaveSection.swift
  "end-group": "End group",
  "ending-group": "Ending group…",
  "group-status": "Group status",
  "ending-detail":
    "Everyone is being removed. Messaging and group changes are disabled while the final update is processed.",
  "ended-detail": "This group was permanently disbanded. No one can send new messages or make group changes.",
  dismiss: "Dismiss",

  // whitenoise-ios/whitenoise-ios/Conversation/GroupRecoveryView.swift and GroupRecoveryModel.swift
  "sync-parked-title": "This chat stopped syncing",
  "sync-parked-detail": "Messages you send will wait until it catches up.",
  retrying: "Retrying",
  "sync-retry-failed": "Couldn’t retry syncing. Try again.",
  "refused-title": "Group change refused",
  "refused-one": "{host} refused a group change you made. Members who use only that server may not get it.",
  "refused-one-large": "{host} refused a group change you made because it was too large. Members who use only that server may not get it.",
  "refused-many": {
    one: "{count} server refused a group change you made. Members who use only that server may not get it.",
    other: "{count} servers refused a group change you made. Members who use only those servers may not get it.",
  },
  "refused-many-large": {
    one: "{count} server refused a group change you made because it was too large. Members who use only that server may not get it.",
    other: "{count} servers refused a group change you made because it was too large. Members who use only those servers may not get it.",
  },
  "refusal-dismiss-failed": "Couldn’t dismiss this warning. Try again.",
  "recovery-failed": "Unable to restore group synchronization.",
  "reinvites-pending": "Some invites are being retried automatically.",
  "reinvites-failed": "Some invites could not be restored. Invite those people again from the group’s details.",
  "review-rejoin": "Review the request to rejoin",
  "recovery-check-failed": "Couldn’t check group recovery. Try again.",
  "rejoin-title": "Rejoin group?",
  "rejoin-invited-by": "Invited by",
  "rejoin-replaces":
    "Rejoining replaces this device’s current group state with the invited copy. Your saved message history is kept.",
  "rejoin-trust": "Only rejoin if you trust this request. A newer group version alone does not make it trustworthy.",
  "rejoin-confirm": "Rejoin group",
  "rejoin-decline": "Decline request",
  "rejoin-failed": "Couldn’t apply this request. Review the latest offer and try again.",

  // whitenoise-ios/whitenoise-ios/Settings/QuarantinedGroupsView.swift and QuarantinedGroupsViewModel.swift
  // Its row on Advanced, and the page's title (UI spec U13, #415); White Noise's "Quarantined groups"
  "could-not-open": "Chats that could not be opened",
  "could-not-open-hint": "Groups this device couldn’t read, to try again",
  "quarantined-loading": "Loading quarantined groups",
  "quarantined-empty": "No quarantined groups",
  "quarantined-empty-detail": "Every stored group for this profile hydrated successfully.",
  "quarantined-groups": "Groups",
  "quarantined-explainer":
    "Marmot quarantines a stored group when it cannot safely hydrate its MLS state. Retrying is non-destructive: it does not delete history, bypass validation, or rejoin the group.",
  "quarantined-load-failed": "Load failed",
  "quarantined-retry-loading": "Retry loading",
  "group-id": "Group ID",
  "retry-recovery": "Retry recovery",
  "retrying-recovery": "Retrying recovery…",
  "still-quarantined-detail": "Recovery did not succeed. The group remains quarantined.",
  "retry-failed": "Recovery retry failed",
  recovered: "Group recovered",
  "still-quarantined": "Group is still quarantined",
  "reason-openMlsLoadFailed": "OpenMLS load failed",
  "reason-openMlsLoadFailed-guidance":
    "The stored MLS session could not be opened. Retry may help if storage was temporarily unavailable.",
  "reason-openMlsGroupMissing": "OpenMLS group missing",
  "reason-openMlsGroupMissing-guidance":
    "Marmot has group metadata, but the corresponding OpenMLS state is missing. Retry only helps if that state becomes available.",
  "reason-memberValidationFailed": "Member validation failed",
  "reason-memberValidationFailed-guidance":
    "Loaded member credentials or ratchet-tree state failed validation. Retry does not bypass that validation.",
  "reason-groupRecordLoadFailed": "Group record load failed",
  "reason-groupRecordLoadFailed-guidance":
    "The stored Marmot group record could not be read or refreshed. Retry may help after a transient storage failure.",
  "reason-pendingCommitRecoveryFailed": "Pending commit recovery failed",
  "reason-pendingCommitRecoveryFailed-guidance":
    "Marmot found a stranded MLS commit but could not recover it. Retry re-runs the same non-destructive recovery.",
  "reason-rewindRestoreFailed": "Rewind restore failed",
  "reason-rewindRestoreFailed-guidance":
    "Reading this group's earlier state left it unable to return to its current state. Restart the app to restore it; retrying here can't clear it.",
  "reason-unsupportedCiphersuite": "Unsupported ciphersuite",
  "reason-unsupportedCiphersuite-guidance":
    "This group uses an encryption ciphersuite that this build of peoples.chat doesn’t support. Update the app to open it.",
} as const;
