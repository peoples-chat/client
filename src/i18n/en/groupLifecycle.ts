// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/GroupChangeAdvisory.swift, GroupDisband.swift, BlockedLeave.swift and
// ChatDestructiveActions.swift, and whitenoise-ios/whitenoise-ios/Core/GroupChangeNotice.swift
// Leaving, disbanding and recovering a group.
export const groupLifecycle = {
  "catching-up-title": "This chat may be out of date",
  "catching-up-message":
    "This device may not have the group's latest changes yet. Changing the group now could split it for everyone. Wait for it to sync, or continue anyway?",
  "catching-up-invite":
    "This device may not have the group's latest changes yet. Inviting now could split the group for everyone and leave the people you invite with an invitation that no longer works. Wait for it to sync, or continue anyway?",
  "catching-up-declined": "Group not changed. Try again once this chat has synced.",
  "undelivered-title": "Last group change not delivered",
  "undelivered-message":
    "The group's last change hasn't reached all of its relays yet. Members who use only those relays may not be able to follow this change. Wait, or continue anyway?",
  "undelivered-declined": "Group not changed. Try again once the last change has reached every relay.",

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
  "blocked-cancel": "Cancel Leaving",
  "cancel-done": "You're still in this group",
  "cancel-failed": "Couldn't cancel leaving",
  "cancel-not-blocked": "This leave is no longer blocked.",
  "leave-pending": "Your leave request is pending. This conversation will update when the group commits it.",
  "leave-last-admin": "You're the only admin, and there's no one here who can take over. Invite someone before you leave.",
  "leave-unavailable": "Leaving isn't available for this chat right now.",
  "leave-handoff": "You're the only admin. You'll pick who takes over before you leave.",
  "leave-delete-instead":
    "You're the only one left in this chat, so there's no one to hand admin to. Remove it from this device to close it out.",

  "notice-review": "Review group changes",
  "notice-already-done": "Another group update replaced your change. Check the current chat details.",
  "notice-not-member": "A group change could not be kept because you are no longer a member of that chat.",
  "notice-invite-superseded": "A group invitation was superseded. Check the chat members before inviting again.",
  "notice-removal-superseded": "A member removal was superseded. Check the chat members before trying again.",
  "notice-update-superseded": "A group update was superseded. Check the current chat details before trying again.",
  "notice-restart": "Restart peoples.chat",
  "notice-restart-message": "A chat couldn't return to its latest state. Restart the app to restore it.",
  "notice-invite": "Invitation not sent",
  "notice-remove": "Member not removed",
  "notice-details": "Group details not updated",
  "notice-leave": "Couldn't leave group",
  "notice-end": "Couldn't end the group",
  "notice-message": "Message not sent",
  "notice-other": "Group change not made",
  "notice-reason-admin": "You're no longer an admin of this group.",
  "notice-reason-member": "You're no longer a member of this group.",
  "notice-reason-not-delivered":
    "It didn't reach any of the group's relays. Check your connection, then try again.",
  "notice-reason-refused": "The group's relays refused it. Check the chat, then try again.",
  "notice-reason-changed": "The group changed while this was waiting to send. Check the chat, then try again.",
} as const;
