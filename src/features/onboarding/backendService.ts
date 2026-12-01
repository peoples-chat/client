// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift
// (AppState: CreateIdentityServicing) and whitenoise-ios/whitenoise-ios/Core/AppState.swift
// (createIdentityForProfileSetup, waitForIdentityProfileSetup, removeUnfinishedSignUpAccount)
import type { AccountItem, Backend } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { type IdentityAccount, type IdentityService, waitForReadiness } from "./service";

/** Named as the session's source names it. */
const asIdentity = ({ label, accountIdHex, signedOut }: AccountItem): IdentityAccount => ({
  accountRef: label,
  accountIdHex,
  signedOut,
});

/** What creating an identity needs, from the back end. */
export function createIdentityService({ commands }: Backend): IdentityService {
  const readiness = (accountRef: string) => unwrap(commands.accountSetupReadiness(accountRef));
  return {
    listAccounts: async () => (await unwrap(commands.listAccounts())).accounts.map(asIdentity),
    loadProfile: async (accountIdHex) => (await unwrap(commands.personProfile(accountIdHex))).profile,
    async removeAccount({ accountRef }) {
      const { removed } = await unwrap(commands.removeAccount(accountRef));
      if (!removed) throw new Error("The account is still here.");
    },
    suggestName: () => commands.randomProfilePseudonym(),
    async createIdentity(initial) {
      const { account, profile } = await unwrap(commands.createIdentity(initial));
      return { account: asIdentity(account), profile };
    },
    // White Noise starts MDK again for `retry`. No command does that yet; MDK itself goes on at the app's next start.
    waitForSetup: (accountRef, { signal }) => waitForReadiness(() => readiness(accountRef), { signal }),
    uploadPhoto: (accountRef, { data, mediaType }) => unwrap(commands.uploadProfileImage(accountRef, data, mediaType)),
    async publishProfile(accountRef, profile) {
      await unwrap(commands.publishUserProfile(accountRef, profile));
    },
    readiness,
  };
}
