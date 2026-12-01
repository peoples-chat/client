// SPDX-License-Identifier: AGPL-3.0-only
// Relay repair, relay editor and checkpoint recovery. Wording from White Noise:
// whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelay{StepView,Editor,RepairSections,FindingPresentation}.swift,
// AccountSetupDiscoverySheet.swift, OnboardingRecoverySection.swift and ImportIdentityView.swift
export const relaySetup = {
  // The step
  suggest: "Suggest a Fix",
  "edit-relays": "Edit Relays",
  "edit-inbox": "Edit Inbox Relays",
  "choose-inbox": "Choose Inbox Relays",
  "replace-with-defaults": "Replace With Default Relays",
  "find-settings": "Find Existing Relay Settings",
  "look-elsewhere": "Look on Another Relay",
  "preparing-changes": "Preparing changes…",
  "changes-not-prepared": "Couldn’t prepare your relay changes",
  "inbox-not-updated": "Couldn’t update your inbox relays",
  "draft-kept": "Your relay draft is still available. Review the changes and try again.",
  "only-changes": "Saving publishes only the changes below. Everything else in your relay list stays as it is.",
  "edit-question-text":
    "Editing withdraws this proposal and keeps the addresses in your draft. Nothing is published until you review and save again.",
  "replace-question-text":
    "We couldn’t check your inbox relays. If you already have an inbox relay list, the default relays will replace it, and relays left out will stop receiving your invitations. You’ll review the change before anything is published.",
  "advice-inbox-edit": "Add a relay that works to your message inbox to continue.",
  "advice-relays-edit": "Add a relay that works to your relay list to continue.",
  "inbox-write-relays": "Write relays",

  // What a proposal changes
  "current-relays": "Current relays",
  "will-be-added": "Will be added",
  "will-be-removed": "Will be removed",
  unchanged: "Unchanged",
  "other-entry": "Other entry",
  relay: "Relay",
  "invalid-address": "Invalid relay address",
  "removed-retired": "This relay is no longer running.",
  "removed-authentication": "This relay asks for a sign-in peoples.chat can’t give it.",
  "removed-payment": "This relay requires payment.",
  "restores-read": "Lets your profile find public information.",
  "restores-write": "Lets your profile publish information.",
  "restores-both": "Lets your profile find and publish public information.",
  "restores-inbox": "Lets you receive chat invitations.",

  // The editor
  "your-changes": "Your relay changes",
  "choose-list": "Choose your relay list",
  "editor-relays-text":
    "Add the relays you want to use. Keep at least one write relay so your profile can publish information.",
  "editor-relays-replaces":
    "This will replace your public relay list, including entries you leave out. You’ll review the full list before anything is published.",
  "editor-inbox-replaces":
    "This replaces your message inbox relay list, including entries you leave out. Nothing is published until you review and approve it.",
  "new-list": "Your new relay list",
  "new-inbox-list": "Your new inbox relay list",
  "uses-explained":
    "Read relays find public information. Write relays publish your public information. A relay can do both.",
  "add-relay": "Add Relay",
  "add-inbox-relay": "Add Inbox Relay",
  "edit-relay": "Edit Relay",
  "edit-inbox-relay": "Edit Inbox Relay",
  "remove-relay": "Remove Relay",
  "choose-use": "Choose a use",
  "check-entry": "Edit this relay to check its address and uses.",
  "check-highlighted": "Check the highlighted relay before continuing.",
  "missing-write": "Choose at least one write relay so your profile can publish information.",
  "missing-inbox": "Add a relay before continuing.",
  "too-many": "The relay list is too large.",
  "nothing-changed": "This matches your current relay list. Change at least one relay to continue.",
  "review-changes": "Review Changes",
  "relay-url": "Relay URL",
  "url-invalid": "Enter a valid relay URL, like wss://relay.example.com.",
  "use-for": "Use For",
  read: "Read",
  "read-text": "Find public information on this relay.",
  write: "Write",
  "write-text": "Publish your public information to this relay.",
  "use-missing": "Choose Read, Write, or both.",
  add: "Add",
  done: "Done",

  // Searching another relay
  "find-relay-settings": "Find Relay Settings",
  "find-your-settings": "Find Your Settings",
  "search-title": "Search a relay you’ve used before",
  "search-relays-text":
    "Enter a relay address from another app where you use this profile. We’ll look there for your existing relay settings.",
  "search-inbox-text":
    "Choose a relay you’ve used with this profile. We’ll look there for your existing settings without publishing anything.",
  "search-publishes-nothing": "Searching won’t publish changes to your profile or replace your relay list.",
  "search-relay": "Search Relay",

  // A setup that cannot be read
  "recovery-title": "Sign-In Recovery",
  "recovery-loading": "Loading profiles…",
  "reset-title": "Reset setup to sign in again",
  "reset-text": {
    one: "We couldn’t restore this profile’s saved sign-in setup. Choose Recover Setup below, then sign in again with its private key.",
    other:
      "We couldn’t restore these profiles’ saved sign-in setup. Choose Recover Setup for the profile you want to use, then sign in again with its private key.",
  },
  "ready-title": "Ready to sign in",
  "ready-text": {
    one: "Sign in with this profile’s private key.",
    other: "Choose a profile and sign in with its private key.",
  },
  "unnamed-profile": "Unnamed profile",
  npub: "npub",
  "recover-setup": "Recover Setup",
  "remove-profile": "Remove Profile from This Device",
  "sign-in-other": "Sign In with Another Account",
  "recover-question": "Recover Sign-In Setup?",
  "recover-question-text":
    "This signs the profile out and resets its setup. You’ll need its private key to sign in again.",
  "recover-question-evidence": "Only the latest recovery record is kept. Nothing on relays changes.",
  "remove-question": "Remove Profile from This Device?",
  "remove-question-text":
    "Your saved key and local chats will be deleted. Keep your private key to sign in again. Published data stays on relays.",
  "remove-confirm": "Remove Profile",
  "not-recovered": "Couldn’t recover setup. Try again.",
  "not-removed": "Couldn’t remove this profile. Try again.",
  removed: "Profile removed from this device.",
  "enter-profile-key": "Enter this profile’s private key",
} as const;
