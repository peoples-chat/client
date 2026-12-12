// SPDX-License-Identifier: AGPL-3.0-only
// Getting around: rail, tab bar and headers.
export const nav = {
  back: "Back",
  content: "Content",
  details: "Details",
  main: "Main",
  "other-profiles-unread": {
    one: "{shown} unread message in your other profiles",
    other: "{shown} unread messages in your other profiles",
  },
  // The own picture on the chat list, which opens the profiles and, under them, the settings (#529).
  "profiles-and-settings": "{name}: profiles and settings",
  "resize-list": "Resize the list",
  sections: "Sections",
  "settings-and-profile": "Settings and profile",
} as const;
