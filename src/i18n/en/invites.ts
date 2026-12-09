// SPDX-License-Identifier: AGPL-3.0-only
// Somebody joined by one of the account's invite links. White Noise has no invitation links: the texts are UI spec P0
// card 5's (boards 7.1.9 and 7.1.10).
export const invites = {
  "joined-toast": "{name} joined from your invite",
  "joined-body": "Say hello.",
  "joined-preview": "Joined from your invite. Say hello.",
  "joined-line": "{name} joined from your invite link",
  "encrypted-line": "Messages and calls here are end-to-end encrypted",
  new: "New",
  someone: "Someone",
  "quick-replies": "Quick replies",
  "reply-hi": "Hi {name}!",
  "reply-hi-unnamed": "Hi!",
  "reply-made-it": "You made it",
  // The joiner's first chat (UI spec P0, card 9; board 7.2.3): the line of docs/invite-protocol.md, section 8.3.
  "invited-line": "{name} invited you. Say hello.",
  "reply-here": "I am here",
} as const;
