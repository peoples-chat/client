// SPDX-License-Identifier: AGPL-3.0-only
import { IncomingShare } from "../share/IncomingShare";
import { LockScreen } from "./LockScreen";
import { OpenedLinks } from "./OpenedLinks";

/** Over the whole app, whoever is signed in. */
export function PhoneOverlay() {
  return (
    <>
      <OpenedLinks />
      <IncomingShare />
      <LockScreen />
    </>
  );
}
