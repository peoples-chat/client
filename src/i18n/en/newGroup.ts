// SPDX-License-Identifier: AGPL-3.0-only
// New group and requests. Titles and labels from the design (m-group-new-members, m-group-new-name) where it has them; the
// other wording from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewGroupPickerView.swift, NewGroupSetupView.swift,
// Recipients/GroupMemberOutcomePresentation.swift and MissingKeyPackageInvitationPresentation.swift,
// Conversation/ConversationView.swift (ConversationInvitePresentation, inviteResponseArea) and ConversationViewModel.swift
export const newGroup = {
  // Who is in it
  title: "New group",
  chosen: { one: "{count} chosen", other: "{count} chosen" },
  "chosen-people": "Selected",
  remove: "Remove {name}",
  search: "Who’s in?",
  "empty-hint": "Paste someone’s code or a name@domain address to add someone you haven't chatted with yet.",
  next: "Next",

  // What it is called
  "name-title": "Name the group",
  name: "Group name",
  "name-optional": "Group name (optional)",
  "name-required-hint": "A group name is required when creating it without members.",
  "name-optional-hint": "Groups without a name show their members instead.",
  description: "Description",
  members: "Members",
  you: "You",
  admin: "Admin",
  "members-later": "You can add members after creating the group.",
  create: "Start the group",

  // How long messages stay
  timer: "Disappearing messages",
  "timer-off": "Off",
  "timer-off-hint": "Messages are kept until you delete them.",
  "timer-hint": "Messages are deleted for everyone after the selected time.",

  // What became of it
  "create-failed": "Couldn't create chat",
  "people-not-added": { one: "Couldn't add this person", other: "Couldn't add {count} people" },
  "more-not-added": { one: "{count} more couldn't be added.", other: "{count} more couldn't be added." },

  // What became of the people picked. From whitenoise-mac: MemberResolutionReport.swift, ChatCreationFailure.swift.
  "needs-update": "{name} needs to update their app before they can be invited.",
  "needs-update-unnamed": "This user needs to update their app before they can be invited.",

  // An invitation
  accept: "Accept",
  decline: "Decline",
  "accept-failed": "Couldn't accept request",
  "confirm-failed": "Couldn't confirm request",
  "decline-failed": "Couldn't decline request",
  "no-longer-available": "This request is no longer available.",

  // A request, as the design words it (m-request; 5.2.10 to 5.2.13, 5.3.17)
  delete: "Delete",
  "not-in-contacts": "Not in your contacts",
  "request-person": "Accept to reply. {name} won't know you've seen this.",
  "request-person-prompt": "{name} wants to chat with you",
  "request-group": "{name} invited you to {group} · {members}",
  "request-group-prompt": "{name} invited you to {group}",
  "request-delete-title": "Delete this request?",
  "request-decline-title": "Decline this request?",
  "request-left-group": "The group will see that you left.",
  "request-left-person": "{name} will see that you left.",
  "request-only-admin":
    "You're the only admin of this group, so it needs you first. Accept, then pick another admin before you leave.",
  called: "What’s it called?",
} as const;
