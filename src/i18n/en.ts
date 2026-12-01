// SPDX-License-Identifier: AGPL-3.0-only
// The English text. Other languages have the same keys.
import { uiText } from "../ui/en";

export const en = {
  ...uiText,
  "app.name": "peoples.chat",
  "calls.empty": "No calls yet",
  "calls.none-selected": "No call selected",
  "calls.title": "Calls",
  "chats.empty": "No chats yet",
  "chats.none-selected": "No chat selected",
  "chats.title": "Chats",
  "nav.back": "Back",
  "nav.main": "Main",
  "nav.profile": "Your profile",
  "nav.sections": "Sections",
  "nav.settings-and-profile": "Settings and profile",
  "runtime-error.account-busy": "This account is still catching up. Try again in a moment.",
  "runtime-error.busy": "peoples.chat is still finishing another secure background operation. Please try again.",
  "runtime-error.keystore": "The account keystore is unavailable right now.",
  "runtime-error.other": "Please try again.",
  "runtime-error.storage-full": "This device is out of storage. Free up some space and try again.",
  "runtime-error.storage-root": "The storage folder could not be created.",
  "runtime-error.unavailable": "The secure runtime isn't ready yet. Try again in a moment.",
  "settings.title": "Settings",
  "settings.version": "Version {version}, MDK {mdkVersion}",
} as const;
