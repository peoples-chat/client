// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation links. UI spec P0 card 5 (boards 7.1.9 and 7.1.10), on what the back end tells:
// `inviteJoined` and the used invites `invites` answers (docs/invite-protocol.md).
// The chats somebody joined by one of an account's invite links, kept on this device: the list's "New" until the chat is
// opened, its preview while nothing was written, and the line and quick replies in the chat.
import { useSyncExternalStore } from "react";
import { deviceStorage } from "../../app/deviceStorage";
import type { Invite, InviteJoined, PresentedChatRow } from "../../backend/backend";
import type { Translate } from "../../i18n";
import { departureOf } from "../chats/preview";
import { personName, previewLine } from "../chats/text";

export const joinedChatsKey = "invites.joinedChats";

export interface JoinedChat {
  joinerAccountIdHex: string;
  /** The inviter's note of whom the invite was for. */
  forName: string | null;
  /** Not opened since they joined: the list marks it "New". */
  fresh: boolean;
}

const keyOf = (accountIdHex: string, groupIdHex: string) => `${accountIdHex.toLowerCase()}:${groupIdHex.toLowerCase()}`;

const isJoined = (value: unknown): value is JoinedChat => {
  if (typeof value !== "object" || value === null) return false;
  const { joinerAccountIdHex, forName, fresh } = value as Record<string, unknown>;
  return (
    typeof joinerAccountIdHex === "string" &&
    (forName === null || typeof forName === "string") &&
    typeof fresh === "boolean"
  );
};

const storage = deviceStorage();
const listeners = new Set<() => void>();
let read: { raw: string | null; chats: Readonly<Record<string, JoinedChat>> } = { raw: null, chats: {} };

/** What is stored; it is only parsed again when it is another text, so that a chat is the same object until it changes. */
function stored(): Readonly<Record<string, JoinedChat>> {
  const raw = storage.getItem(joinedChatsKey);
  if (raw !== read.raw) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw ?? "{}");
    } catch {
      // What cannot be read is no joined chats.
    }
    const entries = typeof parsed === "object" && parsed !== null ? Object.entries(parsed) : [];
    read = { raw, chats: Object.fromEntries(entries.filter(([, chat]) => isJoined(chat))) as Record<string, JoinedChat> };
  }
  return read.chats;
}

function write(chats: Record<string, JoinedChat>) {
  storage.setItem(joinedChatsKey, JSON.stringify(chats));
  for (const listener of [...listeners]) listener();
}

export const joinedChats = {
  get: (accountIdHex: string, groupIdHex: string): JoinedChat | null =>
    stored()[keyOf(accountIdHex, groupIdHex)] ?? null,
  /** Somebody joined just now (`inviteJoined`): the chat is new until it is opened. */
  join({ accountIdHex, groupIdHex, joinerAccountIdHex, forName }: InviteJoined) {
    const chats = { ...stored() };
    chats[keyOf(accountIdHex, groupIdHex)] = { joinerAccountIdHex, forName: forName ?? null, fresh: true };
    write(chats);
  },
  /**
   * The account's used invites: a chat that was joined while this page did not listen, or before this device kept them,
   * is known too, but is not new.
   */
  learn(accountIdHex: string, invites: readonly Invite[]) {
    const chats = { ...stored() };
    let changed = false;
    for (const { state, groupIdHex, usedByAccountIdHex, forName } of invites) {
      if (state !== "used" || !groupIdHex || !usedByAccountIdHex) continue;
      const key = keyOf(accountIdHex, groupIdHex);
      if (chats[key]) continue;
      chats[key] = { joinerAccountIdHex: usedByAccountIdHex, forName: forName ?? null, fresh: false };
      changed = true;
    }
    if (changed) write(chats);
  },
  /** The chat was opened: it is no longer new. */
  open(accountIdHex: string, groupIdHex: string) {
    const key = keyOf(accountIdHex, groupIdHex);
    const chat = stored()[key];
    if (!chat?.fresh) return;
    write({ ...stored(), [key]: { ...chat, fresh: false } });
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** The chat of `accountIdHex` if somebody joined it by an invite link; null otherwise. */
export function useJoinedChat(accountIdHex: string | null, groupIdHex: string): JoinedChat | null {
  return useSyncExternalStore(joinedChats.subscribe, () =>
    accountIdHex === null ? null : joinedChats.get(accountIdHex, groupIdHex),
  );
}

/**
 * What the joiner is called: the account's nickname for them, then whom the invite was for, then the name this device
 * knows of their profile. Null when there is none of them.
 */
export function joinerName(names: { nickname?: string | null; forName?: string | null; profileName?: string | null }) {
  return personName(names.nickname) ?? personName(names.forName) ?? personName(names.profileName);
}

/** The row's line while nothing was written in the chat (7.1.9); null when the row says something else. */
export function joinedPreview(chat: PresentedChatRow, joined: JoinedChat | null, t: Translate): string | null {
  if (!joined || departureOf(chat) !== null || chat.row.lastMessage) return null;
  // A draft says "Draft: …", as in any chat.
  const { preview } = chat;
  if (preview.type === "draft" && (previewLine(preview.draft.text) || preview.draft.attachmentCount > 0)) return null;
  return t("invites.joined-preview");
}

/** The quick replies of the inviter's first chat (7.1.10): "Hi Mor!" and "You made it". */
export function joinedReplies(name: string | null, t: Translate): string[] {
  return [name ? t("invites.reply-hi", { name }) : t("invites.reply-hi-unnamed"), t("invites.reply-made-it")];
}
