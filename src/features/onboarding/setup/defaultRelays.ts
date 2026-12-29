// SPDX-License-Identifier: AGPL-3.0-only
// What "Use Default Relays" adds, to show before it does: a copy of core/crates/marmot/src/runtime/deployment.rs, which decides and
// names its White Noise source. A test compares the two.

/** An inbox relay list's, and where existing settings are searched. */
export const inboxRelays: readonly string[] = [
  "wss://relay.us.whitenoise.chat",
  "wss://relay.eu.whitenoise.chat",
  "wss://relay.peoples.chat",
];

/** A relay list's. */
export const accountRelays: readonly string[] = [
  "wss://relay.us.whitenoise.chat",
  "wss://relay.eu.whitenoise.chat",
  "wss://nos.lol",
  "wss://relay.primal.net",
  "wss://whitenoise.nostrdev.com",
  "wss://relay.peoples.chat",
];
