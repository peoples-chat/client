// SPDX-License-Identifier: AGPL-3.0-only
// Group details and members. Titles from the design (m-group-details, d-group, m-timer) where it has them; the other wording
// from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupDetailsView.swift, GroupDetailsViewModel.swift,
// GroupInfoEditSheet.swift, GroupRetentionEditorSheet.swift, GroupRetentionPresentation.swift and GroupChangeAdvisory.swift
export const groupDetails = {
  title: "Group details",
  open: "Group details",
  photo: "Photo",
  "set-image": "Set group image",
  "member-count": { one: "Group · {count} member", other: "Group · {count} members" },
  "add-description": "Add Description",
  edit: "Edit",
  "group-id": "Group ID",
  advanced: "Advanced",
  // The one section for admins (5.3.19).
  "group-admin": "Group admin",
  "stop-admin": "Stop being an admin",
  "end-group": "End group",

  // Settings
  timer: "Disappearing messages",
  "timer-off": "Off",

  // Members
  members: { one: "{count} member", other: "{count} members" },
  "search-members": "Search members",
  "no-match": "No members match your search.",
  "see-all": { one: "See all {count} member", other: "See all {count} members" },
  "admins-only": "Only admins can add or manage members.",
  you: "You",
  admin: "Admin",
  // The member sheet (5.3.20).
  "view-profile": "View profile",
  "make-admin": "Make admin",
  "remove-admin": "Remove as admin",
  "remove-from-group": "Remove from group",
  "open-profile": "Open the profile of {name}",

  // Adding people: the row's title is the design's (m-group-details), the sheet's wording White Noise's (AddMembersSheet.swift)
  "add-members": "Add members",
  "add-members-title": "Add Members",
  selected: { one: "{count} selected", other: "{count} selected" },
  invite: "Invite",
  "invite-sending": "Inviting…",
  "already-member": "That profile is already in this group.",

  // Asking first
  "remove-title": "Remove this member?",
  "remove-message": "They'll stop receiving new messages in this group.",
  "remove-confirm": "Remove from Group",
  "step-down": "Step Down as Admin",
  "step-down-title": "Step down as admin?",
  "step-down-message": "You'll stay in the group, but another admin will need to restore your admin status.",
  "step-down-confirm": "Step Down",
  "advisory-continue": "Continue anyway",
  "advisory-wait": "Wait",

  // While it is published, and after
  publishing: "Publishing group update.",
  inviting: "Inviting members…",
  invited: { one: "Invited {count} member", other: "Invited {count} members" },
  "invite-failed": "Invite failed",
  "removing-member": "Removing member…",
  "member-removed": "Member removed",
  "remove-failed": "Couldn't remove member",
  "making-admin": "Making admin…",
  "removing-admin": "Removing admin…",
  "made-admin": "Made admin",
  "admin-removed": "Admin removed",
  "admin-failed": "Couldn't change admin",
  "stepping-down": "Stepping down…",
  "stepped-down": "You stepped down as admin",
  "step-down-failed": "Couldn't step down",
  "updating-info": "Updating group info…",
  "info-updated": "Group info updated",
  "info-failed": "Couldn't update group info",
  "image-updated": "Group image updated",
  "image-removed": "Group image removed",
  "image-failed": "Couldn't update group image",
  "info-saved-image-failed": "Name and description saved. {error}",
  "updating-timer": "Updating disappearing messages…",
  "timer-updated": "Disappearing messages updated",
  "timer-failed": "Couldn't update disappearing messages",
  "accepted-pending": "Saved and waiting to send.",
  "completion-unknown": "Saved; delivery confirmation is pending.",
  "saved-locally": "Saved locally.",
  published: { one: "Published {count} update.", other: "Published {count} updates." },

  // Why a change was refused
  "not-admin": "Only admins can manage group members.",
  "admin-self-remove": "Step down as admin before leaving the group.",
  "last-admin": "Make another member an admin before removing the last admin.",
  "not-member": "That member is no longer in this group.",
  "already-admin": "That member is already an admin.",
  "not-an-admin": "That member is not an admin.",
  ending: "This group is ending. New messages are disabled.",
  "in-flight": "Another group update is still in progress.",

  // Editing the name, description and picture
  "edit-title": "Edit Group Info",
  "group-name": "Group name",
  description: "Description",
  "edit-footer": "Everyone in the group will see this name and description. Leave the description blank to remove it.",
  save: "Save",
  cancel: "Cancel",

  // The timer
  "timer-custom": "Custom",
  "timer-off-hint": "Messages are kept until you delete them.",
  "timer-hint": "Messages are deleted for everyone after the selected time.",
  duration: "Duration",
  unit: "Unit",
  seconds: "Seconds",
  minutes: "Minutes",
  hours: "Hours",
  days: "Days",
  weeks: "Weeks",
  "timer-bounds": "Enter a duration between {min} and {max}.",
  "prune-title": "Delete older messages?",
  "prune-message":
    "This timer also applies to messages already in the chat. Everything older than {duration} will be deleted immediately.",
  "prune-confirm": "Set Timer",
} as const;
