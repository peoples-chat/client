// SPDX-License-Identifier: AGPL-3.0-only
// The names of the people in a group call (#1013), as the tiles of boards 1.7.4 and 2.1.5 and the banner of 1.5.7 and
// 2.1.3 show them: first names ("Astrid", "Mor"). White Noise has no calls; the names come from what this device knows of
// each person (useKnownNames, translated from White Noise's ProfileStore.swift).
import { useLanguage, useT } from "../../i18n";
import { useKnownNames } from "../groups/details/useKnownNames";

/** The first word of a name, as the design's tiles show people. */
export function firstName(name: string | undefined): string | undefined {
  return name?.trim().split(/\s+/)[0] || undefined;
}

/** A name for each of `accountIdsHex`: the first name this device knows, or "Someone" until one is known. */
export function useCallNames(accountIdsHex: readonly string[]): (accountIdHex: string) => string {
  const t = useT();
  const names = useKnownNames(accountIdsHex);
  return (accountIdHex) => firstName(names.get(accountIdHex.toLowerCase())) ?? t("chats.someone");
}

/** "Astrid and Mor", "Astrid, Mor and Jonas", in the app's language. */
export function useListOf(): (names: readonly string[]) => string {
  const { locale } = useLanguage();
  return (names) => new Intl.ListFormat(locale, { type: "conjunction", style: "long" }).format(names);
}
