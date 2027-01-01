// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileExitConfirmation.swift,
// Shared/IdentityFormatter.swift and Settings/IdentityKeyExportPresentation.swift. Which profiles the switcher shows,
// and their marks and counts, are the core's (core/crates/domain/src/session/root/profiles.rs,
// core/crates/domain/src/identity/accounts/attention.rs).
import { type AccountItem, commandErrorOf, type KeyFileOutcome } from "../../../backend/backend";
import { t, userFacingError } from "../../../i18n";

/** A long key with its middle left out. */
export function short(value: string, head = 8, tail = 6): string {
  return value.length > head + tail + 3 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

/** The profile's name. Never a hex key. */
export function nameOf(account: Pick<AccountItem, "displayName" | "npub">): string {
  return account.displayName?.trim() || (account.npub ? short(account.npub) : t("accountSettings.unnamed"));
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
