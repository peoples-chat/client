// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SignUpDraftStore.swift. The invite is ours (UI spec
// P0, card 9): White Noise has no invite links.
import type { Invite } from "../lock/links";
import { displayName } from "./sanitize";
import type { IdentityAccount, ProfileMetadata, ProfilePhoto } from "./service";

const stages = ["editing", "creating", "setup", "uploading", "publishing", "completed", "resetting"] as const;
export type SignUpStage = (typeof stages)[number];

/** A submission that did not finish. Never a key, and never what MDK keeps itself. */
export interface SignUpDraft {
  version: 1;
  id: string;
  revision: number;
  displayName: string;
  // A draft of an earlier version can have `about` too; the form has no About any more, and it is not read.
  photo: ProfilePhoto | null;
  uploadedPhotoUrl: string | null;
  accountRef: string | null;
  accountIdHex: string | null;
  /** The accounts there were before this one was created. */
  baselineAccountIds: string[] | null;
  stage: SignUpStage;
  /**
   * The one-time invite link that was opened before there was a profile: the sign-up leads to the inviter's chat. A
   * draft of an earlier version has none.
   */
  invite?: Invite | null;
}

export function newDraft(invite: Invite | null = null): SignUpDraft {
  return {
    invite,
    version: 1,
    id: crypto.randomUUID(),
    revision: 0,
    displayName: "",
    photo: null,
    uploadedPhotoUrl: null,
    accountRef: null,
    accountIdHex: null,
    baselineAccountIds: null,
    stage: "editing",
  };
}

/** Whether it was submitted. A form that was only filled in is not kept. */
export function requiresRecovery(draft: SignUpDraft): boolean {
  return draft.stage !== "editing" || draft.baselineAccountIds !== null || draft.accountIdHex !== null;
}

/** Whether it is kept over a restart: once it was submitted, or while it holds an invite, so that a restart keeps that. */
export function isKept(draft: SignUpDraft): boolean {
  return requiresRecovery(draft) || (draft.invite ?? null) !== null;
}

/** The identity's first profile. A photo needs the account to upload, so it follows in a later one. */
export function initialProfile(draft: SignUpDraft): ProfileMetadata | null {
  const name = displayName(draft.displayName);
  if (name === null) return null;
  return { name, displayName: name, about: null, picture: null, banner: null, nip05: null, lud16: null };
}

export function matchesPublishedProfile(draft: SignUpDraft, profile: ProfileMetadata): boolean {
  const name = displayName(draft.displayName);
  return (
    profile.name === name &&
    profile.displayName === name &&
    profile.picture === draft.uploadedPhotoUrl
  );
}

export type DraftFailure = "unreadable" | "accountUnavailable" | "ambiguousAccount" | "writeFailed";

export class SignUpDraftError extends Error {
  constructor(readonly reason: DraftFailure) {
    super(reason);
  }
}

/** The account this draft created, among those on the device. */
export function recoveredAccount(draft: SignUpDraft, accounts: IdentityAccount[]): IdentityAccount | null {
  const signedIn = accounts.filter((account) => !account.signedOut);
  if (draft.accountIdHex !== null) {
    const account = signedIn.find(({ accountIdHex }) => accountIdHex === draft.accountIdHex);
    if (account) return account;
    if (draft.stage === "resetting") return null;
    throw new SignUpDraftError("accountUnavailable");
  }
  const before = draft.baselineAccountIds;
  if (!before || signedIn.every(({ accountIdHex }) => before.includes(accountIdHex))) return null;
  // It can have been imported after creation failed. A new account, even the only one, is not proof that it is ours.
  throw new SignUpDraftError("ambiguousAccount");
}

export const draftKey = "onboarding.signUpDraft";
export const maxDraftLength = 16 * 1024 * 1024;

const isText = (value: unknown) => typeof value === "string";
const isTextOrNull = (value: unknown) => value === null || isText(value);

function isPhotoOrNull(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "object") return false;
  const photo = value as Partial<ProfilePhoto>;
  return isText(photo.data) && isText(photo.mediaType) && isText(photo.dim);
}

function isInviteOrNone(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "object") return false;
  const invite = value as Partial<Invite>;
  return isText(invite.npub) && isText(invite.token);
}

function isDraft(value: unknown): value is SignUpDraft {
  if (typeof value !== "object" || value === null) return false;
  const draft = value as Partial<SignUpDraft>;
  const before = draft.baselineAccountIds;
  return (
    isInviteOrNone(draft.invite) &&
    draft.version === 1 &&
    isText(draft.id) &&
    Number.isInteger(draft.revision) &&
    isText(draft.displayName) &&
    isPhotoOrNull(draft.photo) &&
    isTextOrNull(draft.uploadedPhotoUrl) &&
    isTextOrNull(draft.accountRef) &&
    isTextOrNull(draft.accountIdHex) &&
    (before === null || (Array.isArray(before) && before.every(isText))) &&
    (stages as readonly unknown[]).includes(draft.stage)
  );
}

export interface SignUpDraftStore {
  /** Throws when there is one that cannot be read; it stays. */
  load(): SignUpDraft | null;
  /** Throws when it could not be written. An older revision, one of a cleared draft, or one not kept is ignored. */
  save(draft: SignUpDraft): void;
  clear(id: string): void;
  discardUnrestorable(): void;
}

export const bringPeopleKey = "onboarding.bringPeople";

/**
 * "Bring your people", step 2 of a sign-up on a phone (#397), which White Noise does not have: owed by the account the
 * sign-up made until it is shared from or put off. A restart during the step returns to it once, and not again.
 */
export interface BringPeopleStep {
  /** The account it is owed by, or `null`. */
  owed(): string | null;
  owe(accountIdHex: string): void;
  /** Shared, or put off. */
  done(): void;
}

/** Reads what an earlier run left once, now: a step that was there is owed once more, and the next start forgets it. */
export function createBringPeopleStep(
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> = () => localStorage,
): BringPeopleStep {
  const write = (record: { accountIdHex: string; returned: boolean } | null) => {
    try {
      if (record) storage().setItem(bringPeopleKey, JSON.stringify(record));
      else storage().removeItem(bringPeopleKey);
    } catch {
      // A step that cannot be kept is only shown in this run.
    }
  };
  let owed: string | null = null;
  try {
    const record: unknown = JSON.parse(storage().getItem(bringPeopleKey) ?? "null");
    const { accountIdHex, returned } = (record ?? {}) as { accountIdHex?: unknown; returned?: unknown };
    if (typeof accountIdHex === "string" && returned === false) owed = accountIdHex;
  } catch {
    // Unreadable: nothing is owed.
  }
  write(owed === null ? null : { accountIdHex: owed, returned: true });
  return {
    owed: () => owed,
    owe(accountIdHex) {
      owed = accountIdHex;
      write({ accountIdHex, returned: false });
    },
    done() {
      owed = null;
      write(null);
    },
  };
}

/** One draft, in the device's storage. Unlike the session's, a refused write must be known: an account follows it. */
export function createSignUpDraftStore(
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> = () => localStorage,
): SignUpDraftStore {
  let lastRevision = -1;
  let currentId: string | null = null;
  const closed = new Set<string>();

  const clear = (id: string) => {
    if (currentId !== null && currentId !== id) return;
    storage().removeItem(draftKey);
    closed.add(id);
    currentId = null;
    lastRevision = -1;
  };

  return {
    load() {
      let draft: unknown;
      try {
        const text = storage().getItem(draftKey);
        if (text === null) return null;
        if (text.length > maxDraftLength) throw new Error("too large");
        draft = JSON.parse(text);
      } catch {
        throw new SignUpDraftError("unreadable");
      }
      if (!isDraft(draft)) throw new SignUpDraftError("unreadable");
      currentId = draft.id;
      lastRevision = Math.max(lastRevision, draft.revision);
      if (isKept(draft)) return draft;
      clear(draft.id);
      return null;
    },
    save(draft) {
      if (!isKept(draft) || closed.has(draft.id)) return;
      if (currentId === draft.id && draft.revision <= lastRevision) return;
      try {
        const text = JSON.stringify(draft);
        if (text.length > maxDraftLength) throw new Error("too large");
        storage().setItem(draftKey, text);
      } catch {
        throw new SignUpDraftError("writeFailed");
      }
      currentId = draft.id;
      lastRevision = draft.revision;
    },
    clear,
    discardUnrestorable: () => clear(currentId ?? crypto.randomUUID()),
  };
}
