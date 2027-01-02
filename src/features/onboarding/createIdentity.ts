// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift
// The sign-up form as its screen uses it. The core runs the sign-up and keeps its journal (`openSignUp`,
// `sendSignUp`, identity/sign_up/); here are the field's text, the photos this page chose, and the opening of the app
// with the account.
import type {
  Backend,
  ProfilePhoto,
  SignUpCommand,
  SignUpFailure,
  SignUpInvite,
  SignUpPhase,
  SignUpView,
} from "../../backend/backend";
import { displayName } from "./sanitize";
import type { IdentityAccount } from "./service";

export type { SignUpFailure, SignUpPhase };

export const offersRetry = (failure: SignUpFailure) => failure !== "tooLarge";

/** The photo could not be kept on this device. */
export class PhotoStorageError extends Error {}

export interface SignUpState {
  /** What is typed. Starts empty, as the design draws it; White Noise fills in a made-up name. */
  displayName: string;
  photo: ProfilePhoto | null;
  phase: SignUpPhase;
  failure: SignUpFailure | null;
  /** Changes with every failure, also when the same one comes again. */
  failures: number;
  finished: boolean;
  resetting: boolean;
  /** A journal could not be matched with the accounts. Only discarding it goes on. */
  restorationBlocked: boolean;
  /** It was submitted: starting over is offered. */
  submitted: boolean;
  resetPending: boolean;
  busy: boolean;
  submitting: boolean;
  invite: SignUpInvite | null;
}

export const isSubmitting = ({ submitting }: SignUpState) => submitting;
export const isBusy = ({ busy }: SignUpState) => busy;
export const isResetPending = ({ resetPending }: SignUpState) => resetPending;
/** At once, as it is typed; the core checks the name again when it is submitted. */
export const hasValidName = (state: SignUpState) => displayName(state.displayName) !== null;

/** What the screen has of one form; a new one replaces it when the form starts afresh. */
export interface SignUpModel {
  state(): SignUpState;
  subscribe(listener: () => void): () => void;
  edit(change: { displayName?: string }): void;
  /** Writes the edits now. */
  save(): void;
  /** `null` removes it. Throws a `PhotoStorageError`, and keeps the one before, when it cannot be saved. */
  acceptPhoto(photo: ProfilePhoto | null): Promise<void>;
  /** Finishes a start-over the user agreed to. Creates nothing, and suggests no name. */
  prepare(signal: AbortSignal): Promise<void>;
  /** `enter` opens the app with the finished account. */
  submit(signal: AbortSignal, enter: (account: IdentityAccount) => Promise<void>): Promise<void>;
  /** Removes the unfinished account from this device and empties the form. */
  startOver(signal: AbortSignal): Promise<boolean>;
  /** Only the form of a journal that could not be restored. */
  discardUnrestorableDraft(): Promise<boolean>;
}

const blank: SignUpView = {
  version: "0",
  form: "0",
  displayName: "",
  hasValidName: false,
  photo: null,
  phase: "editing",
  failure: null,
  failures: 0,
  offersRetry: false,
  finished: false,
  resetting: false,
  busy: false,
  submitting: false,
  submitted: false,
  resetPending: false,
  restorationBlocked: false,
  presents: false,
  invite: null,
  held: null,
};

/** The sign-up's view as the core sends it, with what the page adds: the field's text and the photos it knows. */
export function createSignUpForms({ commands }: Backend) {
  let view = blank;
  /** What is typed while edits are on their way: the core's name, restored or emptied, is shown once they arrived. */
  let typed: string | null = null;
  let editing = 0;
  /** The photos by the view's `photo`: those this page chose keep their identity. */
  const photos = new Map<string, ProfilePhoto>();
  /** Photos chosen whose answer has not come: the view's photo is one of them, not one to read. */
  let choosing = 0;
  /** The photo being read from the core. */
  let reading: string | null = null;
  const listeners = new Set<() => void>();
  let state = stateOf();
  let model = modelOf();
  /** One command after the other, as they were sent: an edit before a submission reaches the core first. */
  let queue: Promise<unknown> = Promise.resolve();

  function stateOf(): SignUpState {
    const { photo } = view;
    return {
      displayName: typed ?? view.displayName,
      photo: photo === null ? null : (photos.get(photo) ?? null),
      phase: view.phase,
      failure: view.failure,
      failures: view.failures,
      finished: view.finished,
      resetting: view.resetting,
      restorationBlocked: view.restorationBlocked,
      submitted: view.submitted,
      resetPending: view.resetPending,
      busy: view.busy,
      submitting: view.submitting,
      invite: view.invite,
    };
  }

  function changed() {
    state = stateOf();
    for (const listener of [...listeners]) listener();
  }

  /** A newer view replaces what is shown; one of a new form replaces the form. */
  function show(next: SignUpView) {
    if (BigInt(next.version) < BigInt(view.version)) return;
    const afresh = next.form !== view.form;
    view = next;
    if (afresh) {
      typed = null;
      model = modelOf();
    }
    readPhoto();
    changed();
  }

  /** A photo of an earlier run, or one the core has from elsewhere: it is read once. */
  function readPhoto() {
    const { photo } = view;
    if (photo === null || photos.has(photo) || choosing > 0 || reading === photo) return;
    reading = photo;
    const done = () => {
      if (reading === photo) reading = null;
    };
    void commands.signUpPhoto().then((read) => {
      done();
      if (read && view.photo === photo && !photos.has(photo)) {
        photos.set(photo, read);
        changed();
      }
    }, done);
  }

  function send(command: SignUpCommand) {
    const sent = queue.then(() => commands.sendSignUp(command));
    queue = sent.catch(() => {});
    return sent.then((answer) => {
      show(answer.view);
      return answer;
    });
  }

  /** What runs stops when `signal` is aborted: the screen is gone, or the runtime closes. */
  async function until<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const cancel = () => void commands.sendSignUp({ type: "cancel" }).catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await work();
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  function modelOf(): SignUpModel {
    const own: SignUpModel = {
      state: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      edit({ displayName: name }) {
        if (name === undefined || view.busy) return;
        typed = name;
        editing += 1;
        changed();
        void send({ type: "edit", displayName: name })
          .catch(() => {})
          .finally(() => {
            editing -= 1;
            if (editing > 0) return;
            typed = null;
            changed();
          });
      },
      save: () => void send({ type: "save" }).catch(() => {}),
      async acceptPhoto(photo) {
        choosing += 1;
        try {
          const answer = await send({ type: "setPhoto", photo });
          if (!answer.done) throw new PhotoStorageError();
          if (photo && answer.view.photo !== null) photos.set(answer.view.photo, photo);
        } finally {
          choosing -= 1;
          readPhoto();
          changed();
        }
      },
      async prepare(signal) {
        if (signal.aborted) return;
        await until(signal, () => send({ type: "prepare" }));
      },
      async submit(signal, enter) {
        if (view.busy || view.finished || view.restorationBlocked || view.resetPending || !hasValidName(state)) return;
        const answer = await until(signal, () => send({ type: "submit" }));
        if (!answer.enter) return;
        let entered = true;
        try {
          await enter({ ...answer.enter, signedOut: false });
        } catch {
          entered = false;
        }
        await send({ type: "entered", entered });
      },
      async startOver(signal) {
        return (await until(signal, () => send({ type: "startOver" }))).done;
      },
      async discardUnrestorableDraft() {
        return (await send({ type: "discard" })).done;
      },
    };
    return own;
  }

  return {
    model: () => model,
    view: () => view,
    show,
    send,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type SignUpForms = ReturnType<typeof createSignUpForms>;
