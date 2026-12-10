// SPDX-License-Identifier: AGPL-3.0-only
// White Noise shows each of its notices above the chats at once (whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift,
// with DeviceAttentionBannerView.swift and Core/HistoryNotices.swift). peoples.chat shows one card (#409, UI spec 5.2).

/**
 * The chat list's cards, the most urgent first: a device (a new sign-in, this device removed, a device that wants to link);
 * messages that may be missing; the card about people of a new profile (#396); notifications that are off, shown once;
 * backing up the profile (U8); bringing chats over (U25, U34). The last two come with their own cards.
 */
export const listCards = ["device", "history", "people", "notifications", "backup", "bringChats"] as const;

export type ListCard = (typeof listCards)[number];

/** The one card the list shows: the first in the order that is due. */
export function firstCard(due: Partial<Record<ListCard, boolean>>): ListCard | null {
  return listCards.find((card) => due[card] === true) ?? null;
}
