// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SignUpRecovery.swift and
// whitenoise-ios/whitenoise-ios/Core/AppState.swift (refreshAccounts, as far as it knows of sign-ups)
// The sign-up as the app keeps it: longer than its screen, and over a restart.
import type { Account, AccountsSource } from "../../app/session";
import { answeredError, commandErrorOf } from "../../backend/backend";
import { asRuntimeError } from "../../runtime/runtimeError";
import type { Invite } from "../lock/links";
import { createSignUpModel, type SignUpModel } from "./createIdentity";
import { browserPhotos, type PhotoTools } from "./photo";
import type { IdentityAccount, IdentityService } from "./service";
import {
  type BringPeopleStep,
  createBringPeopleStep,
  createSignUpDraftStore,
  isKept,
  matchesPublishedProfile,
  recoveredAccount,
  type SignUpDraft,
  type SignUpDraftStore,
} from "./signUpDraft";

/** They say nothing about the draft: the app starts again, and asks again. */
const transient = [
  "runtimeBusy", "runtimeStopping", "runtimeUnavailable", "storageBusy", "storageClosed", "keystoreUnavailable",
  "RuntimeBusy", "RuntimeStopping", "StorageBusy", "StorageClosed", "KeystoreUnavailable",
];

function isTransient(error: unknown): boolean {
  const code = asRuntimeError(answeredError(error))?.code ?? commandErrorOf(error)?.code;
  return code !== undefined && transient.includes(code);
}

const asIdentity = ({ accountRef, accountIdHex, signedOut }: Account): IdentityAccount => ({
  accountRef,
  accountIdHex,
  signedOut,
});

export interface SignUpOptions {
  service: IdentityService;
  store?: SignUpDraftStore;
  photos?: PhotoTools;
  /** Step 2 of a sign-up on a phone (#397). Read once, when the app starts. */
  bringPeople?: BringPeopleStep;
}

export function createSignUp({
  service,
  store = createSignUpDraftStore(),
  photos = browserPhotos,
  bringPeople = createBringPeopleStep(),
}: SignUpOptions) {
  let model = createSignUpModel(service);
  let restored = false;
  let restoring: Promise<void> | null = null;
  /** Whether the form is to be shown without being asked for: an earlier run left it unfinished. */
  let presents = false;
  /** The invite of a sign-up that an earlier run finished, which nobody opened the chat of yet. */
  let leftInvite: Invite | null = null;
  const listeners = new Set<() => void>();

  function replace(next: SignUpModel) {
    model = next;
    for (const listener of [...listeners]) listener();
  }

  /**
   * The note to self comes after the profile, so a sign-up cut short once that was published may not have it yet (#395).
   * One that cannot be made now leaves the form, whose Continue makes it.
   */
  async function madeNote(account: IdentityAccount): Promise<boolean> {
    try {
      await service.makeNoteToSelf(account);
      return true;
    } catch {
      return false;
    }
  }

  async function restoreDraft(accounts: IdentityAccount[]) {
    let saved: SignUpDraft | null = null;
    try {
      saved = store.load();
      if (!saved) {
        model.configure(store);
        return;
      }
      let draft = saved;
      const account = recoveredAccount(draft, accounts);
      let profile = null;
      if (account && draft.stage !== "resetting") {
        draft = { ...draft, accountIdHex: account.accountIdHex, accountRef: account.accountRef };
        profile = await service.loadProfile(account.accountIdHex);
        const readiness = await service.readiness(account.accountRef);
        const published = profile !== null && matchesPublishedProfile(draft, profile);
        if (
          readiness === "networkReady" &&
          (draft.stage === "completed" || (draft.stage === "publishing" && published && (await madeNote(account))))
        ) {
          // It was published just before the app could note that it is finished. Its invite still leads to the chat.
          leftInvite = draft.invite ?? null;
          store.clear(draft.id);
          model.configure(store);
          return;
        }
      }
      draft = { ...draft, revision: draft.revision + 1 };
      store.save(draft);
      model.configure(store, draft, account, profile);
      presents = true;
    } catch (error) {
      if (isTransient(error)) throw error;
      model.blockRestoration(store, saved);
      presents = true;
    }
  }

  function restore(accounts: IdentityAccount[]): Promise<void> {
    if (restored) return Promise.resolve();
    restoring ??= restoreDraft(accounts)
      .then(() => {
        restored = true;
      })
      .finally(() => {
        restoring = null;
      });
    return restoring;
  }

  return {
    photos,
    /** "Bring your people": owed by the account a sign-up on a phone made, until it is shared from or put off. */
    bringPeople,
    model: () => model,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Not once it is finished; again when opening the app with the account failed. */
    presents: () => presents && !model.state().finished,
    restore,

    /** The invite link opened before there was a profile (UI spec P0, card 9), until its chat is opened. */
    invite: (): Invite | null => model.state().draft.invite ?? leftInvite,
    /** A newer one replaces it. */
    holdInvite(invite: Invite) {
      model.setInvite(invite);
    },
    /** Its chat was opened, with whichever profile. */
    dropInvite() {
      leftInvite = null;
      model.setInvite(null);
    },

    /** The accounts of `source` that can be used: without one whose sign-up is not finished. */
    accounts: (source: AccountsSource): AccountsSource => ({
      async load() {
        const accounts = await source.load();
        await restore(accounts.map(asIdentity));
        return accounts.filter(({ accountIdHex }) => !model.blocks(accountIdHex));
      },
    }),

    /** Before the form is shown. */
    open() {
      if (model.state().finished) {
        presents = false;
        replace(createSignUpModel(service));
      }
      model.configure(store);
      model.save();
    },

    /** After it. A form that was not submitted is gone. */
    close() {
      const state = model.state();
      if (state.phase !== "editing" && !state.phase.endsWith("Failed")) return;
      if (state.resetting) return;
      presents = false;
      if (state.finished || (!isKept(state.draft) && !state.restorationBlocked)) {
        replace(createSignUpModel(service));
      }
    },

    /** `refresh` loads the accounts, and the draft with them. */
    async retryRestoration(refresh: () => Promise<void>) {
      if (!model.state().restorationBlocked || restoring) return;
      const before = model;
      replace(createSignUpModel(service));
      restored = false;
      presents = false;
      try {
        await refresh();
        if (!restored) throw new Error("The accounts were not loaded.");
      } catch {
        restored = true;
        presents = true;
        replace(before);
      }
    },
  };
}

export type SignUp = ReturnType<typeof createSignUp>;
