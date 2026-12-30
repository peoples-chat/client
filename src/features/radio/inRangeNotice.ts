// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no radio. Design audit P22, board 1.8.8: "A contact comes within radio range".
// The page's side of the notice that a contact came within radio range (#1046). The back end decided when
// (core/crates/domain/src/radio/notice.rs: once per arrival, only while the internet is down, with the switch on); the page names
// the contact as it does elsewhere (the account's nickname, then the name this device knows) and shows it on a computer
// as it shows MDK's notifications, unless the account's notifications are off.
import type { Backend, RadioContactInRange, ShownNotification } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import type { Translate } from "../../i18n";
import { usableName } from "../people/identity";
import { storedNickname } from "../profile/nicknames";

/** Shown again for the same contact, it replaces the one before. */
export const inRangeIdentifier = ({ accountIdHex, contactIdHex }: RadioContactInRange) =>
  `radio-in-range:${accountIdHex.toLowerCase()}:${contactIdHex.toLowerCase()}`;

/** The notice in the page's words. */
export function wordInRange(notice: RadioContactInRange, name: string | null, t: Translate): ShownNotification {
  return {
    identifier: inRangeIdentifier(notice),
    title: t("radio.in-range-title", { name: name ?? t("radio.in-range-someone") }),
    body: t("radio.in-range-body"),
  };
}

/** The contact's name: the account's nickname for them, else the name this device knows, without the network. */
async function nameOf(backend: Backend, { accountIdHex, contactIdHex }: RadioContactInRange): Promise<string | null> {
  const nickname = storedNickname(accountIdHex, contactIdHex)?.trim();
  if (nickname) return nickname;
  try {
    const [identity] = await unwrap(backend.commands.cachedIdentities([contactIdHex]));
    return usableName(identity?.resolvedName);
  } catch {
    return null;
  }
}

/**
 * Shows the notice, unless the account's notifications are off (`accountRef` null: the account isn't signed in here).
 * Answers whether it was shown.
 */
export async function showInRange(
  backend: Backend,
  notice: RadioContactInRange,
  accountRef: string | null,
  t: Translate,
): Promise<boolean> {
  if (accountRef === null) return false;
  try {
    const settings = await backend.commands.notificationSettings(accountRef);
    if (settings.status === "ok" && !settings.data.localNotificationsEnabled) return false;
  } catch {
    // A switch that can't be read is on: it is about attention, as docs/notifications.md says.
  }
  const shown = await backend.commands.showDesktopNotification(wordInRange(notice, await nameOf(backend, notice), t));
  return shown.status === "ok";
}
