// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SignUpRecovery.swift and
// whitenoise-ios/whitenoise-ios/Core/AppState.swift (refreshAccounts, as far as it knows of sign-ups)
// The sign-up as the app keeps it: longer than its screen, and over a restart. The core keeps its journal and reads
// what an earlier run left (`restoreSignUp`); the page follows it (`openSignUp`).
import type { Account, AccountsSource } from "../../app/session";
import type { Backend } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { handedOver } from "../../backend/deviceSettings";
import { followSubscription } from "../../backend/subscription";
import type { Invite } from "../lock/links";
import { createSignUpForms, type SignUpModel } from "./createIdentity";
import { browserPhotos, type PhotoTools } from "./photo";
import { type BringPeopleStep, createBringPeopleStep } from "./bringPeopleStep";

export interface SignUpOptions {
  backend: Backend;
  photos?: PhotoTools;
  /** Step 2 of a sign-up on a phone (#397). Read once, when the app starts. */
  bringPeople?: BringPeopleStep;
}

export function createSignUp({
  backend,
  photos = browserPhotos,
  bringPeople = createBringPeopleStep(),
}: SignUpOptions) {
  const forms = createSignUpForms(backend);
  let following = false;

  /** The core's sign-up is followed once something asks for it. */
  function follow() {
    if (following) return;
    following = true;
    followSubscription(backend, (channel) => backend.commands.openSignUp(channel), {
      onSnapshot: forms.show,
      onUpdate: forms.show,
      // It is followed again when it can be: meanwhile the answers to its commands show it.
      onError: () => {},
      onScopeClosed: () => {
        following = false;
      },
    });
  }

  const quietly = (sent: Promise<unknown>) => void sent.catch(() => {});

  return {
    photos,
    /** "Bring your people": owed by the account a sign-up on a phone made, until it is shared from or put off. */
    bringPeople,
    model: (): SignUpModel => forms.model(),
    subscribe(listener: () => void) {
      follow();
      return forms.subscribe(listener);
    },
    /** Whether the form is to be shown without being asked for: an earlier run left it unfinished. */
    presents: () => forms.view().presents,

    /** The invite link opened before there was a profile (UI spec P0, card 9), until its chat is opened. */
    invite: (): Invite | null => forms.view().invite,
    /** A newer one replaces it. */
    holdInvite: (invite: Invite) => quietly(forms.send({ type: "holdInvite", invite })),
    /** Its chat was opened, with whichever profile. */
    dropInvite: () => quietly(forms.send({ type: "dropInvite" })),

    /**
     * The accounts of `source` that can be used: without one whose sign-up is not finished. What the web view kept of a
     * sign-up is the core's first.
     */
    accounts: (source: AccountsSource): AccountsSource => ({
      async load(): Promise<Account[]> {
        const accounts = await source.load();
        follow();
        await handedOver(backend.commands);
        forms.show(await unwrap(backend.commands.restoreSignUp()));
        const { held } = forms.view();
        return accounts.filter(({ accountIdHex }) => accountIdHex !== held);
      },
    }),

    /** Before the form is shown: `prepare` of its model does what opening it takes. */
    open: () => follow(),

    /** After it. A form that was not submitted is gone. */
    close: () => quietly(forms.send({ type: "close" })),

    /** Reads the journal again; `refresh` loads the accounts, which it may have held back. */
    async retryRestoration(refresh: () => Promise<void>) {
      await forms.send({ type: "retryRestoration" }).catch(() => {});
      await refresh().catch(() => {});
    },
  };
}

export type SignUp = ReturnType<typeof createSignUp>;
