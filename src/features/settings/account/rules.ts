// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/AccountsView.swift (switcherAccounts,
// unreadBadgeCount, Status), Settings/ProfileExitConfirmation.swift, Shared/IdentityFormatter.swift and
// Settings/IdentityKeyExportPresentation.swift
import type { AccountsSource } from "../../../app/session";
import { type AccountAttentionState, type AccountItem, type Backend, commandErrorOf } from "../../../backend/backend";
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

/** The count on an account's row; null hides it. Attention without unread messages still counts as one. */
export function unreadBadge(state: AccountAttentionState | undefined): number | null {
  return state?.type === "ready" && state.hasUnread ? Math.max(state.unreadCount, 1) : null;
}

export type RowStatus = "active" | "signedOut" | "readOnly" | null;

/** Being the active profile outranks the other marks. */
export function rowStatus(
  { signedOut, localSigning }: Pick<AccountItem, "signedOut" | "localSigning">,
  active: boolean,
): RowStatus {
  if (active) return "active";
  if (signedOut) return "signedOut";
  return localSigning ? null : "readOnly";
}

/**
 * Whether the back end can remove it. MDK refuses to sign out or wipe an account that cannot sign (`SecretNotFound`); only
 * one that is signed out already goes without that (src-tauri/src/accounts/mod.rs, `remove`).
 */
export function canErase(
  account: Pick<AccountItem, "localSigning" | "externalSigning" | "signedOut" | "unlinked">,
): boolean {
  return account.localSigning || account.externalSigning || (account.signedOut && !account.unlinked);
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
  switch (commandErrorOf(error)?.code) {
    case "EmptyPassphrase":
      return t("accountSettings.enter-password");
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

/** The session's accounts from the back end. */
export function backendAccounts(backend: Backend): AccountsSource {
  return {
    async load() {
      const { accounts } = await unwrap(backend.commands.listAccounts());
      return accounts.map((account) => ({
        accountRef: account.label,
        accountIdHex: account.accountIdHex,
        displayName: nameOf(account),
        signedOut: account.signedOut,
      }));
    },
  };
}
