// SPDX-License-Identifier: AGPL-3.0-only
// Linked devices. Wording from White Noise: whitenoise-ios/whitenoise-ios/Devices/ (LinkedDevicesView.swift,
// LinkedDeviceDetailView.swift, NewDeviceLinkView.swift, DeviceLinkApprovalView.swift, AddDeviceView.swift,
// DeviceLinkCodeView.swift, DeviceAttentionBannerView.swift, DeviceLinkPresentation.swift, LinkThisDeviceCopy.swift) and
// whitenoise-mac/whitenoise-mac/Features/Devices/ (DeviceUnlinkMonitor.swift, ImportedHistoryViews.swift), with
// "White Noise" as "peoples.chat" and "this Mac" or "this iPhone" as "this device".
export const devices = {
  title: "Devices",
  // The list
  "this-device-section": "This device",
  "other-devices": "Your other devices",
  "no-other-devices": "No other devices yet.",
  "not-linked": "This device isn’t linked to any other devices.",
  "started-fresh": "This device started fresh. Only chats you’re invited to from now on appear here.",
  "closed-chats": {
    one: "{count} chat can’t add your other devices.",
    other: "{count} chats can’t add your other devices.",
  },
  "leftover-chats": {
    one: "{count} chat still includes a device you removed. A chat admin can remove it.",
    other: "{count} chats still include a device you removed. A chat admin can remove it.",
  },
  "try-again": "Try again",
  "add-device": "Add a new device",
  "link-this-device": "Link to another device",
  "linking-in-progress": "Linking in progress…",
  "link-footer":
    "Use “Add a new device” on a device that already has your chats. Use “Link to another device” on the new device, to bring your chats to it.",
  "already-linked-move":
    "This device is already linked to other devices. Linking it to another device moves it to that device’s list.",
  "finish-before-move":
    "Finish linking your new device before moving this device. Moving now can stop it from joining your chats.",
  "link-requests": "Link requests",
  "wants-to-link": "A device wants to link",
  "other-profiles": "Other profiles",
  "wants-to-link-profile": "A device wants to link {name}.",
  review: "Review",
  "review-switches": "Review switches to that profile to compare the emoji.",
  "moving-section": "Moving this device",
  "move-waiting": "Waiting to join your other device’s list",
  "move-joining": "Joining your other device’s list",
  "move-made": "Moved to your other device’s list",
  "move-failed": "Couldn’t move to your other device’s list",
  "move-sibling": "{name} is still in your old device list. Link it from that device.",
  dismiss: "Dismiss",
  // Device rows
  "unnamed-device": "Unnamed device",
  "this-device": "This device",
  "active-now": "Active now",
  "last-active": "Last active {when}",
  removing: "Removing…",
  "signing-out": "Signing out…",
  moved: "Moved to another device list",
  inactive: "Inactive",
  "not-seen": "Not seen for 30 days",
  "joining-chats": "Joining chats: {done} of {total}",
  "adding-to-chats": "Adding to chats: {done} of {total}",
  // Sign-ins
  "sign-ins": "Sign-ins to review",
  "no-sign-ins": "No sign-ins to review.",
  "sign-ins-footer":
    "Sign-ins this device doesn’t recognize. To link one that’s yours, tap it and follow the steps on that device; mark one you don’t recognize as not you.",
  "check-now": "Check now",
  "start-fresh": "No, start fresh",
  "linked-elsewhere": "Linked on another device",
  "rejected-elsewhere": "Marked as not you on another device",
  "before-this-device": "Signed in before this device",
  "new-sign-in": "New sign-in",
  "last-seen": "last seen {when}",
  appeared: "appeared {when}",
  "signed-out": "signed out",
  "previously-linked":
    "A device previously linked here is missing from this device’s list. Open both devices to check the link.",
  actions: "Actions",
  "link-this-device-action": "Link this device…",
  "not-now": "Not now",
  "not-me": "This wasn’t me",
  "reject-title": "Mark sign-in as not you?",
  "reject-message":
    "Your devices will refuse to link this sign-in and will warn you about it. Use this only if you didn’t sign in there.",
  "start-fresh-title": "Start fresh on this device?",
  "start-fresh-message":
    "Your earlier sign-ins won’t be asked about again, and only chats you’re invited to from now on appear here. You can still link this device to one of them later.",
  "start-fresh-action": "Start fresh",
  // Out of sync
  stalled: "This device is out of sync",
  "stalled-message":
    "This device can no longer catch up with your other devices. Reset its links, then link it to another device again.",
  "reset-and-link": "Reset and link again",
  "reset-title": "Reset this device’s links?",
  "reset-message":
    "This device forgets its list of your other devices and publishes a new messaging key so it can be linked again. Your chats, messages and private key stay on this device.",
  reset: "Reset",
  "key-package-overdue":
    "This device couldn’t refresh its messaging key for over a week, so people may soon be unable to add it to new chats. Keep peoples.chat open and online so your devices can sync.",
  // Compromise
  "compromise-title": "Someone else may have your private key",
  "compromise-message":
    "Someone published from your profile where your devices didn’t. Anyone with your private key can read and send messages as you.",
  "compromise-short": "Someone published from your profile where your devices didn’t.",
  "compromise-rejected": "A sign-in marked as not you, {when}",
  "compromise-foreign-key": "A messaging key this device didn’t make, {when}",
  // One device
  name: "Name",
  "device-name": "Device name",
  save: "Save",
  "name-footer": "Your devices see this name. Leave it empty to clear it.",
  "label-too-long": "Enter a shorter device name.",
  app: "App",
  linked: "Linked",
  activity: "Activity",
  status: "Status",
  "linked-by": "Linked by",
  "inactive-message":
    "Your devices haven’t heard from this one for about a month. Unless you keep it, it’s removed after about three months.",
  "keep-device": "Keep this device",
  "remove-this-device": "Remove this device",
  chats: "Chats",
  "add-to-all-chats": "Add to all my chats",
  "bring-history": "Bring chat history",
  "keep-while-inactive": "Keep while inactive",
  "settings-footer":
    "“Add to all my chats” lets your devices add this one to chats it isn’t in yet; turning it off doesn’t remove it from any. “Bring chat history” sends it earlier messages when it’s added. “Keep while inactive” stops your devices removing it after a long time away.",
  "remove-device": "Remove device",
  "remove-title": "Remove “{name}”?",
  "remove-message":
    "It’s removed from your devices and from every chat it can be removed from, and stops getting messages in those chats. A chat admin can remove it from any chat that still includes it. To use it again, sign in on it and link it anew.",
  remove: "Remove",
  "sign-out-hint": "To remove this device you’re using, sign out with “Wipe local data” turned on.",
  "device-gone": "This device is no longer in your device list.",
  // Linking, on the new device
  close: "Close",
  "link-this-title": "Link this device",
  "link-intro": "Bring your chats to this device from a device where you’re already signed in to this profile.",
  "link-step-1": "Open peoples.chat on your other device.",
  "link-step-2": "A request to link this device appears there.",
  "link-step-3": "Check that both devices show the same emoji, then confirm on both.",
  "waiting-title": "Waiting for your other device",
  "waiting-message":
    "Open peoples.chat on a device that’s already signed in to this profile. It needs to be online. The request appears there and expires after 10 minutes.",
  "compare-title": "Compare emoji",
  "compare-message": "Check that your other device shows the same emoji, in the same order.",
  "confirm-other-title": "Confirm on your other device",
  "confirm-other-message": "Tap “They match — link device” on your other device to finish.",
  "linking-title": "Linking…",
  "joining-message": "Your other device is adding this one. Keep peoples.chat open on both devices.",
  "device-linked": "Device linked",
  "linked-message": "Your chats appear here as your other device adds this one to them.",
  "not-linked-title": "Not linked",
  "mismatch-message":
    "The devices weren’t linked. If you didn’t expect different emoji, someone else may have your private key.",
  "start-linking": "Start linking",
  "cancel-linking": "Cancel linking",
  "they-match": "They match",
  "they-dont-match": "They don’t match",
  done: "Done",
  "name-this-device": "Name this device",
  "save-name": "Save name",
  "name-saved": "Name saved",
  // Why a link ended
  "end-cancelled": "Linking was cancelled.",
  "end-cancelled-elsewhere": "Linking was cancelled on the other device.",
  "end-codes-differ": "The emoji didn’t match, so the devices weren’t linked.",
  "end-verification-failed":
    "The devices couldn’t verify each other, so they weren’t linked. If this keeps happening, someone else may have your private key.",
  "end-timed-out": "Linking took too long and stopped. Try again with both devices open.",
  "end-answered-elsewhere": "Another of your devices answered this request.",
  "end-cannot-link": "These devices can’t be linked. One of them may need to update peoples.chat.",
  "end-rejected": "This sign-in was marked as not you, so it wasn’t linked.",
  "end-link-failed": "Linking didn’t finish. Try again with both devices open.",
  // Linking, on the device that is signed in
  "link-new-title": "Link new device",
  "request-gone": "This request is no longer active.",
  "approve-compare-message":
    "A device signed in to your profile wants to link. Only link it if it shows the same emoji, in the same order.",
  "new-device": "New device",
  "choices-footer":
    "“Add to all my chats” adds the new device to the chats your devices are in. “Bring chat history” sends it those chats’ messages.",
  "this-device-heading": "This device",
  "this-device-name": "This device’s name",
  "own-name-footer": "Your other devices show this device by this name.",
  "match-and-link": "They match — link device",
  "mismatch-title": "Device not linked",
  "mismatch-alert":
    "If you didn’t try to link a device, someone else may have your private key. Review sign-ins in Settings → Devices.",
  ok: "OK",
  "checking-title": "Checking the new device",
  "checking-message": "A device signed in to your profile wants to link. The emoji appear in a moment.",
  "already-linked-title": "Already linked",
  "cannot-link-title": "Can’t link this device",
  "cannot-link-now-title": "Can’t link right now",
  // What a request says
  "prompt-preparing": "Checking the new device…",
  "prompt-comparing": "Compare the emoji on both devices.",
  "prompt-competing":
    "More than one device is asking to link at the same time. To keep your profile safe, none of them can be linked. Cancel on the new device and try again.",
  "prompt-rate-limited": "Too many link requests. Try again {when}.",
  "prompt-cannot-link": "This device can’t be linked. It may need to update peoples.chat.",
  "prompt-too-many": "Your profile already has 20 devices. Remove one before linking another.",
  "prompt-linking": "Linking… Keep peoples.chat open on both devices.",
  "prompt-linked": "The new device is linked.",
  "prompt-added-elsewhere": "{device} was added by {by}.",
  // Adding a device
  "add-message": "Your new device asks to link, and you approve it here.",
  "add-step-1": "On the new device, install peoples.chat and sign in with this profile’s private key.",
  "add-step-2": "There, open Settings → Devices and tap “Link to another device”.",
  "add-step-3": "Check that both devices show the same emoji, confirm on the new device, then approve here.",
  "show-keys": "Show this profile’s keys",
  "waiting-request": "Waiting for a request…",
  "up-to-date": "Both devices need an up-to-date version of peoples.chat.",
  // The code
  "emoji-code": "Emoji to compare",
  "emoji-position": "{description}, {position} of {count}",
  // The chat list's banner
  "linking-this-device": "Linking this device",
  "continue-other": "Continue on your other device.",
  "compare-before-linking": "Compare the emoji on both devices before linking it.",
  show: "Show",
  // After setup, on the new device
  "offer-title": "Signed in on another device?",
  "offer-message": "Link this device to your other device to bring your chats here.",
  "offer-action": "Link this device",
  // Unlinked
  "unlinked-title": "This device was unlinked",
  "unlinked-message":
    "Another of your linked devices removed this device, so it no longer gets updates for this profile. You can delete everything this profile kept on this device.",
  "unlinked-message-named":
    "Another of your linked devices removed this device from {name}, so it no longer gets updates for that profile. You can delete everything it kept on this device.",
  "delete-everything": "Delete everything",
  later: "Later",
  "could-not-delete": "Couldn’t delete this profile",
  // Imported history
  "from-backup": "Messages above were restored from a backup",
  "from-device": "Messages above came from {name}",
  "another-device": "another device",
  "receiving-history": "Bringing earlier messages from your other device…",
  "receiving-history-retrying": "Still trying to bring earlier messages from your other device…",
  // The default name of this device
  "kind-iphone": "iPhone",
  "kind-android": "Android phone",
  "kind-computer": "Computer",
} as const;
