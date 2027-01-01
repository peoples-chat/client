// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppState.swift (completeAccountExit for a destructive
// exit; eraseAppData's per-account cleanup)
// What the front end keeps of an account outside the back end goes when the back end says the account is gone. The files
// pictures were cut from, the account's names for others and what it deleted for itself are the core's, and go with the
// account there.
import type { EventPayload } from "../../../backend/backend";
import { deviceStorage, type SessionStorage } from "../../../app/deviceStorage";
import { setDeveloperMode } from "../system/rules";
import { forgetBackup } from "./backup";

/** For every way an account leaves the device: deleted, removed here only, wiped after an unlink, or erased. */
export function forgetAccount(
  { label, accountIdHex }: EventPayload<"accountRemoved">,
  storage: SessionStorage = deviceStorage(),
) {
  setDeveloperMode(label, false, storage);
  forgetBackup(accountIdHex, storage);
}
