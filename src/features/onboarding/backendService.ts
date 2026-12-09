// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift
// (AppState: CreateIdentityServicing) and whitenoise-ios/whitenoise-ios/Core/AppState.swift
// (createIdentityForProfileSetup, waitForIdentityProfileSetup, removeUnfinishedSignUpAccount)
import type { AccountItem, Backend } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { makeNoteToSelf } from "../chats/noteToSelf";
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
    // Here only, as White Noise's `removeUnfinishedSignUpAccount`: it was made offline, maybe, and has nothing to leave.
    async removeAccount({ accountRef }) {
      const { removed } = await unwrap(commands.removeAccountLocally(accountRef));
      if (!removed) throw new Error("The account is still here.");
    },
    async createIdentity(initial) {
      const { account, profile } = await unwrap(commands.createIdentity(initial));
      return { account: asIdentity(account), profile };
    },
    async waitForSetup(accountRef, { retry, signal }) {
      // MDK's start resumes a journaled setup after its bounded tries stop; creating again could make a second account.
      if (retry) {
        signal.throwIfAborted();
        await unwrap(commands.resumeAccountSetup(accountRef));
      }
      await waitForReadiness(() => readiness(accountRef), { signal });
    },
    uploadPhoto: (accountRef, { data, mediaType }) => unwrap(commands.uploadProfileImage(accountRef, data, mediaType)),
    async publishProfile(accountRef, profile) {
      await unwrap(commands.publishUserProfile(accountRef, profile));
    },
    readiness,
    async makeNoteToSelf({ accountRef, accountIdHex }) {
      // The new account's scope, which the app opens with it next.
      const { scopeId } = await unwrap(commands.activateAccountScope(accountRef));
      await makeNoteToSelf(commands, scopeId, accountIdHex);
    },
  };
}
