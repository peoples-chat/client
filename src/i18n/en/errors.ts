// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/UserFacingError.swift,
// whitenoise-ios/whitenoise-ios/Devices/DeviceLinkPresentation.swift (DeviceGroupRefusal), and
// whitenoise-mac/whitenoise-mac/Core/UserFacingError.swift.
// Which error shows which text is in ../userFacingError.ts.
export const errors = {
  // Anything else
  "please-try-again": "Please try again.",
  "something-went-wrong": "Something went wrong. Please try again.",

  // Blocking and reporting
  "user-blocked": "Unblock this person before sending a message.",
  "block-list-unavailable": "The block list is unavailable. Please try again.",
  "block-uncertain": "The block-list update could not be confirmed. Retry the same change to check its status.",
  "reporting-unavailable": "Reporting to peoples.chat isn’t available in this version of the app.",
  "report-rate-limited": "You’ve sent a lot of reports recently. Try again later.",
  "cannot-report-self": "You can’t report yourself.",
  "cannot-report-person": "This person can’t be reported.",

  // Messages and drafts
  "invalid-edit-target": "This message can't be edited.",
  "draft-conflict": "The saved draft changed. Your text has been preserved.",
  "send-queue-full": "This chat is still catching up. Wait for it to finish, then resend your message.",
  "rejoin-required": "This chat needs to be rejoined before you can send messages.",
  "reaction-not-found": "That reaction was already removed.",
  "too-large-message": "This chat's servers refused this message because it's too large. Shorten it or send fewer attachments.",
  "too-large-welcome": "The invite is too large for the servers of someone you're inviting. Try inviting fewer people at once.",
  "too-large-commit": "This chat's servers refused this group change because it's too large.",
  "too-large-other": "Your servers refused this update because it's too large.",
  publish: "Couldn’t publish to your servers. Check your connection and try again.",
  "transport-closed": "Couldn’t reach your servers. Check your connection and try again.",
  "no-usable-relay": "None of this chat's servers can be used, so nothing was sent.",

  // Accounts and setup
  "duplicate-identity": "Profile already signed in on this device",
  "unknown-account": "This profile isn’t signed in on this device.",
  "account-unlinked":
    "Another of your devices unlinked this one. Sign out of this profile here, then sign in again to link this device anew.",
  "setup-recovery-required": "Incomplete profile setup needs approval to recover.",
  "setup-retry-required": "Profile setup can be resumed. Try signing in again.",
  "setup-not-recoverable": "This incomplete profile setup could not be recovered.",
  "onboarding-required": "Finish setting up this profile before using it.",
  "onboarding-changed": "Setup changed. Review the latest options and try again.",
  "account-busy": "This profile is still catching up. Try again in a moment.",
  "account-timed-out": "The operation may have completed. Refresh the chat before trying again.",
  "account-catch-up": "Couldn’t catch up on messages. Check your connection and try again.",
  "consent-required": "This needs your permission to share usage data first.",

  // Keys and signers
  "secret-not-found": "The profile key isn’t stored on this device.",
  "keystore-unavailable": "The profile key store is unavailable right now.",
  "empty-passphrase": "Enter a password to protect your backup.",
  "passphrase-too-short": "Use a longer password to protect your backup.",
  "encryption-failed": "Couldn’t encrypt your profile key. Please try again.",
  io: "Couldn’t read or write a file on this device. Please try again.",
  "signer-unavailable": "Your signer is unavailable.",
  "signer-mismatch": "Your signer is signed in to a different profile.",
  "signer-rejected": "Your signer declined the request.",
  "signer-logged-out": "Your signer signed this profile out. Connect it again to continue.",
  "signer-permissions": "Review and approve your signer's permissions, then try again.",
  "signer-failed": "Something went wrong with your signer. Please try again.",

  // People and invitations
  "key-package-obsolete": "This person's app is out of date. Ask them to update it and open it, then try again.",
  // 5.2.8: whatever they have not published, a key package or an inbox, it is said in the user's words.
  "cant-get-messages": "This person can't get messages in peoples.chat yet. Ask them to open the app, or invite them.",
  "lookup-incomplete": "Couldn't finish looking this person up. Check your connection and try again.",
  "invalid-identity": "That isn’t a valid public key.",
  "follow-list-unavailable": "Your follow list is unavailable from the servers. Check your connection and server settings, then try again. No follows were changed.",
  "follow-list-too-large": "Your follow list is too large to change here. No follows were changed.",

  // Groups
  "unknown-group": "This chat is no longer available on this device.",
  "invite-not-pending": "This request is no longer pending.",
  "created-chat-pending":
    "The chat was created but isn’t showing yet. It will appear shortly, so don’t create it again.",
  "created-group-report": "The group was created. Open it from your chats rather than creating it again.",
  "chat-loading": "This chat is still loading. Try again in a moment.",
  "chats-loading": "Your chats are still loading. Try again in a moment.",
  "not-group-admin": "Only admins of this group can do that.",
  "admin-cannot-leave": "Step down as admin before you leave this group.",
  "leave-already-requested": "You’re already leaving this group.",
  "leave-not-blocked": "This leave is no longer blocked.",
  "last-admin": "A group needs at least one admin. Make another member an admin first.",
  "disbanding-unsupported": "Some members’ apps can’t end this group yet. Ask them to update peoples.chat.",
  "disbanding-not-enabled": "Ending this group isn’t turned on for it.",
  "account-devices-refused": "This group can’t use multiple devices yet.",
  "group-disbanding": "This group is ending, so it can’t be changed.",
  "group-removed": "You were removed from this group and can no longer send messages here.",
  "group-catching-up": "This chat may be out of date on this device. Wait for it to sync, then try again.",
  "group-commit-undelivered": "The group's last change hasn't reached all of its servers yet. Try again in a moment.",
  "group-commit-pending": "The group's last change is still being sent. Try again once it goes through.",
  "recovery-unsettled": "This chat is still settling. Try rejoining again in a moment.",
  "recovery-mismatch": "This rejoin offer is no longer current. Review the latest offer and try again.",
  "member-not-in-group": "This person isn’t a member of this group.",
  "already-admin": "This person is already an admin.",
  "not-admin": "This person isn’t an admin.",

  // Media
  "media-unsupported": "Unsupported attachment",
  "media-unreadable": "Attachment couldn’t be read",
  "media-invalid": "This attachment can’t be sent in this chat.",
  "attachment-mode": "Download settings need to be refreshed. Reopen the app and try again.",
  "attachment-signed-out": "Sign in to download attachments.",
  "media-unfetchable": "No safe download location is available for this attachment.",
  "media-download-failed": "Attachment download failed. Please try again.",
  "media-stale": "The group changed before this attachment was sent. Attach the file again.",
  "media-unsettled": "This chat is still syncing. Wait a moment, then send the attachment again.",

  // Pairing a radio (the earlier peoples.chat client's core/src/app/pairing.rs; White Noise has no radio)
  "radio-cant-pair": "This device can’t pair a radio yet.",
  "radio-port-gone": "That port is gone. Plug the radio in and look again.",
  "radio-no-answer": "The device didn’t answer. Is it a MeshCore radio with companion firmware for USB?",
  "radio-port-busy": "Couldn’t open the port. Another app may be using it.",
  "radio-failed": "Couldn’t pair the radio. Try again.",
  "radio-bluetooth-off": "Bluetooth is off. Turn it on, then look again.",
  "radio-no-permission": "The app may not use nearby devices. Allow it in the phone’s settings, then look again.",
  "radio-not-bonded": "The phone didn’t pair with the radio. Check the PIN and try again.",
  // On a Mac (#1045)
  "radio-no-permission-mac": "The app may not use Bluetooth. Allow it in System Settings, under Privacy & Security, then look again.",
  "radio-not-bonded-mac": "The Mac didn’t pair with the radio. Check the PIN and try again.",
  // By USB cable on an Android phone (#1072)
  "radio-usb-refused": "The app may not use the radio on the cable. Tap Pair again, then allow it.",
  // A radio's channels (#509)
  "radio-channel-no-radio": "Connect your radio to use its channels.",
  "radio-channel-too-long": "That message is too long for a radio channel.",
  "radio-channel-airtime": "The radio has used its airtime for this hour. Try again later.",
  "radio-channel-failed": "Couldn’t send to the channel. Try again.",

  // Calls (Pika's call_control.rs: "Already in a call", "Chat peer not found"; White Noise has no calls)
  "call-busy": "You’re already in a call.",
  "call-not-found": "This call has ended.",
  "call-wrong-state": "The call can’t do that right now.",
  "call-not-one-to-one": "Calls are between two people for now.",
  // Android's microphone dialog, refused (#1050)
  "call-no-microphone": "Calls need the microphone. Allow it in the phone’s settings, then try again.",
  "call-bad-picture": "The camera’s picture couldn’t be sent.",
  "call-full": "This call is full. Up to four people can be in a call.",
  "call-no-screen-access": "peoples.chat isn’t allowed to record the screen.",
  "call-screen-unavailable": "That screen or window can’t be shared. Try again.",

  // Stickers
  "sticker-invalid": "This sticker pack isn’t valid.",
  "sticker-not-found": "Couldn’t find this sticker pack.",
  "sticker-network": "Couldn’t reach the sticker pack’s servers. Check your connection and try again.",
  "sticker-import": "This sticker pack can’t be imported.",

  // Emoji sets
  "emoji-set-invalid": "This emoji set isn’t valid, or none of its emoji could be installed.",
  "emoji-set-not-found": "Couldn’t find this emoji set.",
  "emoji-set-network": "Couldn’t reach the emoji set’s servers or image hosts. Check your connection and try again.",
  "emoji-set-changed": "This emoji set was updated. Review the new version, then install it.",
  "emoji-set-limit": "You’ve reached the limit for installed emoji. Remove a set, then try again.",
  "emoji-too-large": "An emoji in this set is too large to install.",
  "emoji-unsupported": "An emoji in this set uses an unsupported image format.",
  "emoji-set-cancelled": "Emoji set installation was cancelled.",

  // Storage and runtime
  "storage-full": "This device is out of storage. Free up some space and try again.",
  "storage-busy": "peoples.chat is busy saving. Try again in a moment.",
  stopping: "peoples.chat is shutting down. Reopen it, then try again.",
  "runtime-busy": "Another copy of peoples.chat is using this data. Quit it, then try again.",
  "window-timed-out": "This chat took too long to load. Please try again.",
  "message-unavailable": "The selected message is no longer available.",

  // Linked devices
  "devices-unsupported": "Linking devices isn’t turned on in this build.",
  "devices-linking": "This device is already linking. Finish or cancel that first.",
  "devices-no-link": "There’s no link in progress.",
  "devices-key-unpublished":
    "This device couldn’t publish its messaging key. Check your connection and try again.",
  "devices-unknown-prompt": "This request is no longer active. Start linking again on the new device.",
  "devices-link-unavailable":
    "This device can’t be linked right now. Make sure only one new device is asking to link.",
  "devices-already-linked": "That device is already linked.",
  "devices-sign-in-rejected": "This sign-in was marked as not you, so it can’t be linked.",
  "devices-too-many": "Your profile already has 20 devices. Remove one before linking another.",
  "devices-label": "Enter a shorter device name.",
  "devices-no-group": "This device isn’t linked to any other devices.",
  "devices-unknown": "That device is no longer in your device list.",
  "devices-busy": "Your devices are still syncing an earlier change. Try again in a moment.",
  "devices-this-device": "To remove this device, sign out on it instead.",
  "devices-link-pending": "That device hasn’t finished linking yet. Try again later.",
  "devices-roster-unavailable": "Couldn’t read your device list.",
  "devices-unreachable": "Couldn’t reach your servers to check for sign-ins. Check your connection and try again.",
  "devices-unchecked": "This device hasn’t finished checking for other sign-ins. Try again in a moment.",
  "devices-group-exists": "This device is already linked to your other devices.",
  "devices-sign-in-unknown": "That sign-in is no longer listed.",
  "devices-sign-in-answered": "That sign-in was already answered.",
  "devices-answered-elsewhere": "That sign-in was answered on another device.",
  "devices-unanswered": "That sign-in hasn’t been answered on another device yet.",
  "devices-failed": "Something went wrong with your linked devices. Try again.",
} as const;
