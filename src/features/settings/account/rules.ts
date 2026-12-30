// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/AccountsView.swift (switcherAccounts,
// unreadBadgeCount, Status), Settings/ProfileExitConfirmation.swift, Shared/IdentityFormatter.swift and
// Settings/IdentityKeyExportPresentation.swift
import type { AccountsSource } from "../../../app/session";
import {
  type AccountAttentionState,
  type AccountItem,
  type Backend,
  commandErrorOf,
  type KeyFileOutcome,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { t, userFacingError } from "../../../i18n";

/** A long key with its middle left out. */
export function short(value: string, head = 8, tail = 6): string {
  return value.length > head + tail + 3 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

/** The profile's name. Never a hex key. */
export function nameOf(account: Pick<AccountItem, "displayName" | "npub">): string {
  return account.displayName?.trim() || (account.npub ? short(account.npub) : t("accountSettings.unnamed"));
}

/** The signed-in accounts, the active one first. */
export function switcherAccounts(accounts: readonly AccountItem[], activeRef: string | null): AccountItem[] {
  const signedIn = accounts.filter((account) => !account.signedOut);
  return [
    ...signedIn.filter(({ label }) => label === activeRef),
    ...signedIn.filter(({ label }) => label !== activeRef),
  ];
}

/**
 * The profiles the switcher offers besides the active one: the signed-in others, then those to sign in to again. Advanced's
 * "Other profiles" names them, and the settings home has "Switch profile" while there is one (#529).
 */
export function otherProfiles(accounts: readonly AccountItem[], active: Pick<AccountItem, "label"> | null): AccountItem[] {
  return [
    ...switcherAccounts(accounts, null).filter(({ label }) => label !== active?.label),
    ...keyMissingAccounts(accounts),
  ];
}

/**
 * The accounts that were signed out because their private key is not on this device, which the user can only bring back by
 * signing in with that key. Other signed-out accounts stay out of sight, as they did.
 */
export function keyMissingAccounts<A extends Pick<AccountItem, "signedOut" | "keyMissing" | "unlinked">>(
  accounts: readonly A[],
): A[] {
  return accounts.filter((account) => account.signedOut && account.keyMissing && !account.unlinked);
}

/** The count on an account's row; null hides it. Attention without unread messages still counts as one. */
export function unreadBadge(state: AccountAttentionState | undefined): number | null {
  return state?.type === "ready" && state.hasUnread ? Math.max(state.unreadCount, 1) : null;
}

/**
 * What is unread in the signed-in profiles other than the active one, which the way to the profiles shows while their
 * list is closed (whitenoise-mac/whitenoise-mac/Features/ChatList/SidebarProfileSwitcherView.swift,
 * SidebarProfileAttentionSummary). A profile whose count is not known adds nothing.
 */
export function backgroundUnread(
  attention: ReadonlyMap<string, AccountAttentionState>,
  activeAccountIdHex: string | null,
): number {
  let total = 0;
  for (const [accountIdHex, state] of attention) {
    if (accountIdHex.toLowerCase() !== activeAccountIdHex?.toLowerCase()) total += unreadBadge(state) ?? 0;
  }
  return total;
}

export type RowStatus ="active" | "signedOut" | "readOnly" | null;

/** Being the active profile outranks the other marks. */
export function rowStatus(
  { signedOut, localSigning }: Pick<AccountItem, "signedOut" | "localSigning">,
  active: boolean,
): RowStatus {
  if (active) return "active";
  if (signedOut) return "signedOut";
  return localSigning ? null : "readOnly";
}

export function canExit(options: { wiping: boolean; input: string; name: string; busy: boolean }): boolean {
  return !options.busy && (!options.wiping || (options.name !== "" && options.input === options.name));
}

export function hasExtraSpaces(input: string, name: string): boolean {
  return name !== "" && input !== name && input.trim() === name;
}

export function matchesPhrase(input: string, phrase: string): boolean {
  return phrase !== "" && input.trim() === phrase;
}

const words = ["apple", "bird", "cloud", "dawn", "earth", "field", "green", "harbor", "island", "lake", "moon", "river"];

/** Three different words to type before everything is erased. */
export function erasePhrase(random: () => number = Math.random): string {
  const left = [...words];
  return Array.from({ length: 3 }, () => left.splice(Math.floor(random() * left.length), 1)[0]).join(" ");
}

export function keyExportError(error: unknown): string {
  const failure = commandErrorOf(error);
  switch (failure?.code) {
    case "EmptyPassphrase":
      return t("accountSettings.enter-password");
    case "PassphraseTooShort":
      return t("accountSettings.password-too-short", { minimum: failure.minimum });
    case "SecretNotFound":
      return t("accountSettings.cannot-export");
    case "KeystoreUnavailable":
      return t("errors.keystore-unavailable");
    case "EncryptionFailed":
      return t("accountSettings.encryption-failed", { message: userFacingError(error) });
    default:
      return userFacingError(error);
  }
}

/**
 * How long a password is, to hold against the shortest a protected copy takes (`limits().keyPasswordMinimum`; the core
 * refuses a shorter one). Counted as the user sees characters, as Swift's `String.count` does: an emoji is one.
 */
export function keyPasswordLength(password: string): number {
  return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(password)].length;
}

/**
 * After "Save as a file": whether the export is done (the sheet closes), and what the user is told. A cancelled panel, or a
 * share sheet closed without a choice, says nothing and keeps the export open.
 */
export function keyFileMessage(outcome: KeyFileOutcome): { done: boolean; error?: string; saved?: string } {
  switch (outcome.type) {
    case "saved":
      return { done: true, saved: t("accountSettings.saved-as", { name: outcome.fileName }) };
    case "shared":
      return { done: outcome.completed };
    case "cancelled":
      return { done: false };
    case "noTarget":
      return { done: false, error: t("share.no-target") };
    case "failed":
      return { done: false, error: t("accountSettings.could-not-save") };
  }
}

/** The session's accounts from the back end. */
export function backendAccounts(backend: Backend): AccountsSource {
  return {
    async load() {
      const { accounts } = await unwrap(backend.commands.listAccounts());
      return accounts.map((account) => ({
        accountRef: account.label,
        accountIdHex: account.accountIdHex,
        displayName: nameOf(account),
        pictureUrl: account.pictureUrl,
        signedOut: account.signedOut,
        keyMissing: keyMissingAccounts([account]).length > 0,
      }));
    },
  };
}
