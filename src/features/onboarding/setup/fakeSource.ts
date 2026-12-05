// SPDX-License-Identifier: AGPL-3.0-only
// For tests and tests/browser/onboarding/: the back end's accounts as the session reads them.
import type { AccountsSource } from "../../../app/session";
import type { Backend } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";

export const backendAccounts = (backend: Backend): AccountsSource => ({
  async load() {
    const { accounts } = await unwrap(backend.commands.listAccounts());
    return accounts.map(({ label, accountIdHex, displayName, signedOut }) => ({
      accountRef: label,
      accountIdHex,
      displayName: displayName ?? "",
      signedOut,
    }));
  },
});

/** The private key NIP-19 has as its example. */
export const exampleNsec = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
