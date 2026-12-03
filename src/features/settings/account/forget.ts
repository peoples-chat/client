// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppState.swift (completeAccountExit for a destructive
// exit: MessageHideStore.clearAll, clearContactNicknames; eraseAppData's per-account cleanup)
// What the front end keeps of an account outside the back end goes when the back end says the account is gone.
import type { EventPayload } from "../../../backend/backend";
import { deviceStorage, type SessionStorage } from "../../../app/session";
import { forgetFolders } from "../../chats/folders";
import { forgetHiddenMessages } from "../../conversation/actions/hiddenMessages";
import { clearNicknames } from "../../profile/nicknames";
import { setDeveloperMode } from "../system/rules";

/** For every way an account leaves the device: deleted, removed here only, wiped after an unlink, or erased. */
export function forgetAccount(
  { label, accountIdHex }: EventPayload<"accountRemoved">,
  storage: SessionStorage = deviceStorage(),
) {
  forgetHiddenMessages(accountIdHex, storage);
  clearNicknames(accountIdHex);
  forgetFolders(accountIdHex);
  setDeveloperMode(label, false, storage);
}
