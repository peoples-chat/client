// SPDX-License-Identifier: AGPL-3.0-only
// The app and its shell.
export const app = {
  "crashed-hint": "The app ran into a problem. Reload it to continue.",
  name: "peoples.chat",
  offline: "Waiting for internet connection",
  starting: "Starting peoples.chat",
  "startup-failed": "Startup failed",
  // The band while the runtime starts again (#409), as a chat's header says it.
  connecting: "Connecting…",
} as const;
