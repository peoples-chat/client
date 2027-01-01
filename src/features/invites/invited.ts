// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation links. UI spec P0 card 9 (boards 7.2.2 and 7.2.3), the joiner's side of
// docs/invite-protocol.md, section 5: start or reuse the direct chat with the inviter, send the token once, open the chat.
// The chats this device joined by an invite link, kept on the device for their line and quick replies.
import { useSyncExternalStore } from "react";
import { deviceStorage } from "../../app/deviceStorage";
import type { Commands } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import type { Translate } from "../../i18n";
import { defaultTimerSeconds } from "../chats/preferences";
import { publicKeyOf } from "../conversation/messages/bech32";
import type { Invite } from "../lock/links";
import { createdDespite } from "../people/startChat";

export const invitedChatsKey = "invites.invitedChats";

export interface InvitedChat {
  inviterAccountIdHex: string;
}

const keyOf = (accountIdHex: string, groupIdHex: string) => `${accountIdHex.toLowerCase()}:${groupIdHex.toLowerCase()}`;

const isInvited = (value: unknown): value is InvitedChat =>
  typeof value === "object" && value !== null && typeof (value as Record<string, unknown>).inviterAccountIdHex === "string";

const storage = deviceStorage();
const listeners = new Set<() => void>();
let read: { raw: string | null; chats: Readonly<Record<string, InvitedChat>> } = { raw: null, chats: {} };

/** What is stored; parsed again only when it is another text, so that a chat is the same object until it changes. */
function stored(): Readonly<Record<string, InvitedChat>> {
  const raw = storage.getItem(invitedChatsKey);
  if (raw !== read.raw) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw ?? "{}");
    } catch {
      // What cannot be read is no invited chats.
    }
    const entries = typeof parsed === "object" && parsed !== null ? Object.entries(parsed) : [];
    read = { raw, chats: Object.fromEntries(entries.filter(([, chat]) => isInvited(chat))) as Record<string, InvitedChat> };
  }
  return read.chats;
}

export const invitedChats = {
  get: (accountIdHex: string, groupIdHex: string): InvitedChat | null =>
    stored()[keyOf(accountIdHex, groupIdHex)] ?? null,
  note(accountIdHex: string, groupIdHex: string, inviterAccountIdHex: string) {
    const key = keyOf(accountIdHex, groupIdHex);
    if (stored()[key]) return;
    storage.setItem(invitedChatsKey, JSON.stringify({ ...stored(), [key]: { inviterAccountIdHex } }));
    for (const listener of [...listeners]) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** The chat of `accountIdHex` if it joined it by an invite link; null otherwise. */
export function useInvitedChat(accountIdHex: string | null, groupIdHex: string): InvitedChat | null {
  return useSyncExternalStore(invitedChats.subscribe, () =>
    accountIdHex === null ? null : invitedChats.get(accountIdHex, groupIdHex),
  );
}

/** The quick replies of the joiner's first chat (7.2.3): "Hi Emil!" and "I am here". */
export function invitedReplies(name: string | null, t: Translate): string[] {
  return [name ? t("invites.reply-hi", { name }) : t("invites.reply-hi-unnamed"), t("invites.reply-here")];
}

/**
 * Starts the direct chat with the inviter, or finds the one there is, and sends the token in it, once per chat
 * (`sendInviteToken` answers false after that). Answers the chat. The joiner cannot tell a used or old token from a
 * good one (section 8.3), so every invite leads to the chat. A token that could not be sent leaves a request on the
 * inviter's side, as any chat started by hand.
 */
export async function joinByInvite(
  commands: Pick<Commands, "startDirectConversation" | "sendInviteToken">,
  scope: { scopeId: string; accountIdHex: string },
  invite: Invite,
): Promise<string> {
  let groupIdHex: string;
  try {
    groupIdHex = await unwrap(commands.startDirectConversation(scope.scopeId, invite.npub, defaultTimerSeconds()));
  } catch (error) {
    const created = createdDespite(error);
    if (created === null) throw error;
    groupIdHex = created;
  }
  const inviter = publicKeyOf(invite.npub);
  if (inviter !== null) invitedChats.note(scope.accountIdHex, groupIdHex, inviter);
  // Whatever it answers, the chat opens: an error is not logged, as it could name the token.
  await commands.sendInviteToken(scope.scopeId, groupIdHex, invite.token).catch(() => null);
  return groupIdHex;
}

/** Whether the invite is one of the given accounts' own: there is nobody to join, so its profile opens. */
export function isOwnInvite(invite: Invite, accountIdsHex: readonly string[]): boolean {
  const inviter = publicKeyOf(invite.npub);
  return inviter !== null && accountIdsHex.some((id) => id.toLowerCase() === inviter);
}
