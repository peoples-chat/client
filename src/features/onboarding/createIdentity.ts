// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift
// The sign-up form and its submission. It keeps the identity once it is created, so that trying again never creates a
// second one.
import { commandErrorOf } from "../../backend/backend";
import type { Invite } from "../lock/links";
import { displayName, imageUrl } from "./sanitize";
import type { IdentityAccount, IdentityService, ProfileMetadata, ProfilePhoto } from "./service";
import {
  initialProfile,
  isKept,
  matchesPublishedProfile,
  newDraft,
  recoveredAccount,
  requiresRecovery,
  type SignUpDraft,
  SignUpDraftError,
  type SignUpDraftStore,
  type SignUpStage,
} from "./signUpDraft";

export type SignUpPhase =
  | "editing"
  | "creating"
  | "creationFailed"
  | "finishingSetup"
  | "setupFailed"
  | "uploadingPhoto"
  | "savingProfile"
  | "profileSaveFailed";

export type SignUpFailure =
  | "creation"
  | "setup"
  | "photoUpload"
  | "profile"
  | "draftStorage"
  | "restore"
  | "restart"
  /** Every relay refused it for its size; the same again fails again. */
  | "tooLarge";

export const offersRetry = (failure: SignUpFailure) => failure !== "tooLarge";

/** The failure of a submission that threw `error` during `phase`. */
export function submissionFailure(error: unknown, phase: SignUpPhase): SignUpFailure {
  if (commandErrorOf(error)?.code === "EventTooLarge") return "tooLarge";
  switch (phase) {
    case "creating":
      return "creation";
    case "finishingSetup":
      return "setup";
    case "uploadingPhoto":
      return "photoUpload";
    default:
      return "profile";
  }
}

/** The photo could not be kept on this device. */
export class PhotoStorageError extends Error {}

export interface SignUpState {
  /** Starts empty, as the design draws it; White Noise fills in a made-up name. */
  displayName: string;
  photo: ProfilePhoto | null;
  phase: SignUpPhase;
  failure: SignUpFailure | null;
  /** Changes with every failure, also when the same one comes again. */
  failures: number;
  finished: boolean;
  resetting: boolean;
  /** A saved draft could not be matched with the accounts. Only discarding it goes on. */
  restorationBlocked: boolean;
  draft: SignUpDraft;
}

export const isSubmitting = ({ phase }: SignUpState) =>
  phase === "creating" || phase === "finishingSetup" || phase === "uploadingPhoto" || phase === "savingProfile";
export const isBusy = (state: SignUpState) => isSubmitting(state) || state.resetting;
export const isResetPending = ({ draft }: SignUpState) => draft.stage === "resetting";
export const hasValidName = (state: SignUpState) => displayName(state.displayName) !== null;

export const draftDelay = 350;

const samePhoto = (a: ProfilePhoto | null, b: ProfilePhoto | null) =>
  a === b || (a !== null && b !== null && a.data === b.data && a.mediaType === b.mediaType && a.dim === b.dim);

export function createSignUpModel(service: IdentityService, log: (message: string) => void = console.error) {
  let state: SignUpState = {
    displayName: "",
    photo: null,
    phase: "editing",
    failure: null,
    failures: 0,
    finished: false,
    resetting: false,
    restorationBlocked: false,
    draft: newDraft(),
  };
  const listeners = new Set<() => void>();
  let store: SignUpDraftStore | null = null;
  let configured = false;
  let identity: IdentityAccount | null = null;
  let existingProfile: ProfileMetadata | null = null;
  let uploadedPhotoUrl: string | null = null;
  let saving: ReturnType<typeof setTimeout> | undefined;

  function set(change: Partial<SignUpState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  const fail = (failure: SignUpFailure, change: Partial<SignUpState> = {}) =>
    set({ ...change, failure, failures: state.failures + 1 });

  const changeDraft = (change: Partial<SignUpDraft>) => set({ draft: { ...state.draft, ...change } });

  /** The invite stays: starting over is still for the inviter's chat. */
  function forgetEntries() {
    identity = null;
    existingProfile = null;
    uploadedPhotoUrl = null;
    set({ draft: newDraft(state.draft.invite ?? null), displayName: "", photo: null, phase: "editing" });
    try {
      store?.save(state.draft);
    } catch {
      // The invite is in memory still; a restart loses it.
    }
  }

  /** What was published, or is being, is no longer what is entered. */
  function invalidateCompletionAfterEdits() {
    const { draft } = state;
    if (draft.stage !== "completed" && draft.stage !== "publishing") return;
    const same =
      draft.displayName === state.displayName &&
      samePhoto(draft.photo, state.photo) &&
      draft.uploadedPhotoUrl === uploadedPhotoUrl;
    if (!same) changeDraft({ stage: identity ? "setup" : "editing" });
  }

  function checkpoint(stage?: SignUpStage) {
    if (state.restorationBlocked) throw new SignUpDraftError("unreadable");
    invalidateCompletionAfterEdits();
    if (stage) changeDraft({ stage });
    if (!isKept(state.draft)) return;
    changeDraft({
      displayName: state.displayName,
      photo: state.photo,
      uploadedPhotoUrl,
      ...(identity && { accountRef: identity.accountRef, accountIdHex: identity.accountIdHex }),
      revision: state.draft.revision + 1,
    });
    store?.save(state.draft);
  }

  async function savePendingProfile(account: IdentityAccount, signal: AbortSignal) {
    if (state.photo && uploadedPhotoUrl === null) {
      set({ phase: "uploadingPhoto" });
      checkpoint("uploading");
      signal.throwIfAborted();
      const url = imageUrl(await service.uploadPhoto(account.accountRef, state.photo));
      if (url === null) throw new Error("The media server answered with an address that cannot be used.");
      uploadedPhotoUrl = url;
    }
    signal.throwIfAborted();
    set({ phase: "savingProfile" });
    checkpoint("publishing");
    signal.throwIfAborted();
    const name = displayName(state.displayName);
    await service.publishProfile(account.accountRef, {
      name,
      displayName: name,
      // The form has no About; one published before, by an earlier version of this form, stays.
      about: existingProfile?.about ?? null,
      picture: uploadedPhotoUrl,
      banner: existingProfile?.banner ?? null,
      nip05: existingProfile?.nip05 ?? null,
      lud16: existingProfile?.lud16 ?? null,
    });
  }

  /** The app goes on with the account. The draft stays until it did. */
  async function finish(account: IdentityAccount, enter: (account: IdentityAccount) => Promise<void>) {
    set({ phase: "finishingSetup" });
    checkpoint("completed");
    set({ finished: true });
    try {
      await enter(account);
    } catch (error) {
      set({ finished: false });
      throw error;
    }
    try {
      store?.clear(state.draft.id);
    } catch {
      // It says "completed", and the next start clears it.
    }
  }

  /**
   * The new profile's note to self (#395), then the app. A sign-up that is resumed asks again; the service keeps the one
   * it made. A failure is the setup's, and Try again makes it.
   */
  async function noteAndFinish(
    account: IdentityAccount,
    signal: AbortSignal,
    enter: (account: IdentityAccount) => Promise<void>,
  ) {
    set({ phase: "finishingSetup" });
    signal.throwIfAborted();
    await service.makeNoteToSelf(account);
    signal.throwIfAborted();
    return finish(account, enter);
  }

  async function createAndFinish(signal: AbortSignal, enter: (account: IdentityAccount) => Promise<void>) {
    const retry = identity !== null || state.draft.baselineAccountIds !== null;
    const publicationMayHaveCompleted = state.draft.stage === "publishing";
    signal.throwIfAborted();
    if (!requiresRecovery(state.draft)) checkpoint("creating");
    if (!identity && state.draft.baselineAccountIds !== null) {
      const recovered = recoveredAccount(state.draft, await service.listAccounts());
      if (recovered) {
        identity = recovered;
        existingProfile = await service.loadProfile(recovered.accountIdHex);
      }
    }
    if (!identity) {
      set({ phase: "creating" });
      if (state.draft.baselineAccountIds === null) {
        const accounts = await service.listAccounts();
        changeDraft({ baselineAccountIds: accounts.map(({ accountIdHex }) => accountIdHex) });
      }
      checkpoint("creating");
      signal.throwIfAborted();
      const created = await service.createIdentity(initialProfile(state.draft));
      identity = created.account;
      existingProfile = created.profile;
    }
    const account = identity;
    // "completed" is noted after the note to self was made.
    if (state.draft.stage === "completed") return finish(account, enter);

    set({ phase: "finishingSetup" });
    checkpoint(publicationMayHaveCompleted ? "publishing" : "setup");
    signal.throwIfAborted();
    await service.waitForSetup(account.accountRef, { retry, signal });
    signal.throwIfAborted();
    if (publicationMayHaveCompleted) {
      const profile = await service.loadProfile(account.accountIdHex);
      if (profile && matchesPublishedProfile(state.draft, profile)) return noteAndFinish(account, signal, enter);
    }
    const published = existingProfile !== null && matchesPublishedProfile(state.draft, existingProfile);
    // The name and the text went out with the identity's creation.
    if (!state.photo && uploadedPhotoUrl === null && published) return noteAndFinish(account, signal, enter);

    set({ phase: "savingProfile" });
    await savePendingProfile(account, signal);
    signal.throwIfAborted();
    return noteAndFinish(account, signal, enter);
  }

  const model = {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Whether `accountIdHex` is the account of this sign-up, which is not to be used before it is finished. */
    blocks: (accountIdHex: string) =>
      !state.finished && (identity?.accountIdHex === accountIdHex || state.draft.accountIdHex === accountIdHex),

    /** Once. `restored` is what an earlier run of the app left. */
    configure(
      draftStore: SignUpDraftStore,
      restored: SignUpDraft | null = null,
      account: IdentityAccount | null = null,
      profile: ProfileMetadata | null = null,
    ) {
      if (configured) return;
      configured = true;
      store = draftStore;
      if (!restored || !isKept(restored)) return;
      uploadedPhotoUrl = restored.uploadedPhotoUrl;
      identity = account;
      existingProfile = profile;
      set({ draft: restored, displayName: restored.displayName, photo: restored.photo });
    },

    blockRestoration(draftStore: SignUpDraftStore, restored: SignUpDraft | null) {
      model.configure(draftStore, restored);
      fail("restore", { restorationBlocked: true });
    },

    /** Only the form: which account is whose is not known. */
    discardUnrestorableDraft(): boolean {
      if (!state.restorationBlocked || isBusy(state)) return false;
      try {
        store?.discardUnrestorable();
      } catch {
        fail("restore");
        return false;
      }
      forgetEntries();
      set({ restorationBlocked: false, failure: null });
      return true;
    },

    /**
     * The invite link the sign-up leads to, or none. It is written at once, so that a restart keeps it; a draft that
     * was not submitted goes with it.
     */
    setInvite(invite: Invite | null) {
      const before = state.draft.invite ?? null;
      if (before?.npub === invite?.npub && before?.token === invite?.token) return;
      if (invite === null && !requiresRecovery(state.draft)) {
        try {
          store?.clear(state.draft.id);
        } catch {
          // What could not be removed is an invite the next start leads to again.
        }
        set({ draft: { ...newDraft(), displayName: state.displayName, photo: state.photo } });
        return;
      }
      changeDraft({ invite, revision: state.draft.revision + 1 });
      if (state.restorationBlocked || isBusy(state)) return;
      try {
        checkpoint();
      } catch {
        // It is in memory: the sign-up still leads to the chat.
      }
    },

    edit(change: { displayName?: string }) {
      if (isBusy(state)) return;
      set(change);
      model.scheduleSave();
    },

    /** Saves the edits of a submitted form a moment later. */
    scheduleSave(delay = draftDelay) {
      clearTimeout(saving);
      if (!isKept(state.draft) || state.restorationBlocked || state.finished || isBusy(state)) return;
      saving = setTimeout(model.save, delay);
    },

    save() {
      clearTimeout(saving);
      if (!store || state.restorationBlocked || state.finished || isBusy(state)) return;
      try {
        checkpoint();
      } catch {
        fail("draftStorage");
      }
    },

    /** `null` removes it. Throws a `PhotoStorageError`, and keeps the one before, when it cannot be saved. */
    acceptPhoto(photo: ProfilePhoto | null) {
      if (isBusy(state) || isResetPending(state) || state.restorationBlocked || state.finished) return;
      clearTimeout(saving);
      const before = { photo: state.photo, draft: state.draft };
      const beforeUrl = uploadedPhotoUrl;
      uploadedPhotoUrl = null;
      set({ photo });
      try {
        checkpoint();
      } catch {
        uploadedPhotoUrl = beforeUrl;
        set(before);
        throw new PhotoStorageError();
      }
      if (state.failure === "draftStorage") set({ failure: null });
      if (photo === null && state.failure === "photoUpload") set({ failure: null, phase: "editing" });
    },

    /** Finishes a start-over the user agreed to. Creates nothing, and suggests no name: the design's starts empty. */
    async prepare(signal: AbortSignal) {
      if (signal.aborted || state.restorationBlocked) return;
      if (isResetPending(state)) {
        // The user agreed to it; it is finished before anything else. A failed one waits for the user.
        if (state.failure === "restart") return;
        await model.startOver(signal);
      }
    },

    /** `enter` opens the app with the finished account. */
    async submit(signal: AbortSignal, enter: (account: IdentityAccount) => Promise<void>) {
      if (isBusy(state) || state.finished || state.restorationBlocked || isResetPending(state)) return;
      if (!hasValidName(state)) return;
      clearTimeout(saving);
      invalidateCompletionAfterEdits();
      const resumes = identity !== null || state.draft.baselineAccountIds !== null;
      set({ phase: resumes ? "finishingSetup" : "creating", failure: null });
      try {
        await createAndFinish(signal, enter);
      } catch (error) {
        const { phase } = state;
        if (signal.aborted) {
          set({ phase: "editing" });
          return;
        }
        const failedPhase = !identity ? "creationFailed" : phase === "finishingSetup" ? "setupFailed" : "profileSaveFailed";
        log(`Sign-up failed stage=${phase} code=${commandErrorOf(error)?.code ?? "other"}`);
        if (!(error instanceof SignUpDraftError)) fail(submissionFailure(error, phase), { phase: failedPhase });
        else if (error.reason === "writeFailed") fail("draftStorage", { phase: failedPhase });
        else fail("restore", { phase: failedPhase, restorationBlocked: true });
      }
    },

    /** Removes the unfinished account from this device and empties the form. */
    async startOver(signal: AbortSignal): Promise<boolean> {
      if (isBusy(state) || state.finished || state.restorationBlocked) return false;
      clearTimeout(saving);
      set({ resetting: true, failure: null });
      try {
        checkpoint("resetting");
        identity = recoveredAccount(state.draft, await service.listAccounts());
        checkpoint("resetting");
        if (identity) {
          signal.throwIfAborted();
          await service.removeAccount(identity);
        }
        store?.clear(state.draft.id);
        forgetEntries();
        return true;
      } catch (error) {
        if (error instanceof SignUpDraftError && error.reason !== "writeFailed") {
          fail("restore", { restorationBlocked: true });
        } else if (!signal.aborted) {
          fail("restart");
        }
        return false;
      } finally {
        set({ resetting: false });
      }
    },
  };
  return model;
}

export type SignUpModel = ReturnType<typeof createSignUpModel>;
