// SPDX-License-Identifier: AGPL-3.0-only
// Profiles, nicknames and the own QR code. Wording from the design (m-profile, m-contact) where it has it, else from White
// Noise: whitenoise-ios/whitenoise-ios/Profile/*.swift, Group/GroupsInCommonSection.swift, Settings/ProfileEdit*.swift,
// ShareAndConnectView.swift, ProfileShareCard.swift, Components/WNPhotoSourcePicker.swift and WNQRCodeCard.swift
export const profile = {
  // Somebody's profile
  title: "Profile",
  unreadable: "Couldn't read this profile code.",
  "published-name": "Name from profile: {name}",
  npub: "code",
  photo: "Photo",
  "view-photo": "View photo",
  "photo-hint": "Drag to move the photo. Pinch, scroll or use the slider to zoom.",
  message: "Message",
  actions: "Profile actions",

  // Nickname
  nickname: "Nickname",
  none: "None",
  "set-nickname": "Set nickname",
  "edit-nickname": "Edit nickname",
  "nickname-hint": "Only you see this on this device. Clearing it restores their profile name.",
  remove: "Remove",
  save: "Save",

  // Following
  follow: "Follow",
  unfollow: "Unfollow",
  "follow-failed": "Couldn't update follow status",
  "follow-load-failed": "Couldn't load follow status. Retry.",
  "try-again": "Please try again.",

  // Groups
  "groups-in-common": "Groups in common",
  "groups-count": { one: "{count} group in common", other: "{count} groups in common" },
  "groups-failed": "Couldn't load groups",
  members: { one: "{count} member", other: "{count} members" },
  "add-to-group": "Add to group",
  "add-to-another": "Add to another group",
  "adds-person": "Adds {name} to the group you pick.",
  adding: "Adding…",
  "no-groups": "No available groups",
  "no-groups-hint": "You can add people to groups you administer that they haven't joined.",
  "added-to-group": "Added to group",
  "invite-failed": "Invite failed",

  // The own profile
  own: "Profile",
  done: "Done",
  publishing: "Publishing…",
  saved: "Profile saved",
  name: "Name",
  about: "About",
  "about-placeholder": "A little about you",
  address: "Verified Nostr address",
  "load-failed": "Couldn’t load your profile",
  "save-failed": "Couldn’t save your profile",
  "save-failed-message": "Couldn’t save your profile details. Please try again.",
  "invalid-picture": "Change or remove this photo before saving your profile.",
  "invalid-address": "Enter an address like name@example.com.",
  "public-photo": "Your avatar is public",
  "public-photo-message":
    "The photo is uploaded to a public service, and removing it from your profile may not delete the uploaded copy.",
  continue: "Continue",
  "uploading-photo": "Uploading photo…",

  // Code and link
  "code-and-link": "Your code and link",
  "code-and-link-hint": "People scan it or open the link to start a chat.",
  "show-code": "Show your QR code",
  code: "Profile QR code",
  "open-share": "Open your code and link, {name}",
  "scan-to-connect": "Scan to connect.",
  "code-unavailable": "QR code unavailable",
  "code-unavailable-hint": "You can still share your profile link.",
  share: "Share",
  "copy-link": "Copy link",
  "link-copied": "Link copied",
  "share-failed": "Couldn’t share your link",
  "share-picture": "Share profile picture",
  "picture-copied": "Picture copied",
  "picture-failed": "Couldn't prepare profile picture",
  "picture-failed-message": "Please try sharing again.",
  "card-title": "On peoples.chat? Message me here.",

  // Add someone who is here
  "add-here": "Add someone who is here",
  "my-code": "My code",
  "scan-tab": "Scan",
  "here-line": "Ask them to point their camera at this code. You both land in a chat together.",
  "share-invite-instead": "Share my invite link instead",
  "turn-off-link": "Turn off link",
  "invite-code": "Invite QR code",
  "link-off": "Link turned off",
  "link-off-hint": "Nobody can join with this code now.",
  "new-code": "New code",
  "invite-link-failed": "Couldn’t make an invite link",
} as const;
