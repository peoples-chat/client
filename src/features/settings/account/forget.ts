// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppState.swift (completeAccountExit for a destructive
// exit: MessageHideStore.clearAll, clearContactNicknames; eraseAppData's per-account cleanup)
// What the front end keeps of an account outside the back end goes when the back end says the account is gone.
import type { EventPayload } from "../../../backend/backend";
import { deviceStorage, type SessionStorage } from "../../../app/session";
import { forgetHiddenMessages } from "../../conversation/actions/hiddenMessages";
import { clearOriginals } from "../../onboarding/originalPhoto";
import { clearNicknames } from "../../profile/nicknames";
import { setDeveloperMode } from "../system/rules";
import { forgetBackup } from "./backup";

/** For every way an account leaves the device: deleted, removed here only, wiped after an unlink, or erased. */
export function forgetAccount(
  { label, accountIdHex }: EventPayload<"accountRemoved">,
  storage: SessionStorage = deviceStorage(),
) {
  forgetHiddenMessages(accountIdHex, storage);
  clearNicknames(accountIdHex);
  setDeveloperMode(label, false, storage);
  forgetBackup(accountIdHex, storage);
  void clearOriginals();
}
