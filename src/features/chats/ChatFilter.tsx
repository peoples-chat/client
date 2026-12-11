// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/ChatFolderQuery.kt
// (a group is a chat that is not direct, so one whose kind is not known yet stays with the groups) and
// whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (the Archived view and the empty filters' words).
// One fixed filter over the chat list in place of folders (Brian, 2026-12-06; ui-decisions.md item 34): All, Direct,
// Groups and Archived, drawn as the design's chips (m-chats, d-chats). Nothing to create, rename or order.
import type { ChatListViewQuery } from "../../backend/backend";
import { unfilteredQuery } from "../../backend/chatListQuery";
import { type MessageKey, useT } from "../../i18n";

// Radio channels (#510, Brian 2026-12-11): the connected radio's public channels, which are not MDK's chats, so no other
// filter has them. Shown only while a radio is connected; not chosen at first, as no chip but All is.
export type ChatFilter = "all" | "direct" | "groups" | "archived" | "radio";

/** The filters over MDK's chats. */
export type ChatsFilter = Exclude<ChatFilter, "radio">;

export const chatFilters: readonly ChatFilter[] = ["all", "direct", "groups", "archived", "radio"];

/** What MDK is asked for each filter: Archived is the archived view; the others are over the active chats. */
export const filterQueries: Record<ChatsFilter, ChatListViewQuery> = {
  all: unfilteredQuery("chats"),
  direct: unfilteredQuery("chats", "direct"),
  groups: {
    view: "chats",
    filter: [
      { type: "not", child: 1 },
      { type: "condition", condition: "direct" },
    ],
  },
  archived: unfilteredQuery("archived"),
};

const labels: Record<ChatFilter, MessageKey> = {
  all: "chats.filter-all",
  direct: "chats.filter-direct",
  groups: "chats.filter-groups",
  archived: "chats.archived",
  radio: "chats.filter-radio",
};

/**
 * The chips over the list; All is chosen at start, and the choice is not kept (each start shows All). Radio channels is
 * there while `radio`, a radio is connected.
 */
export function ChatFilterChips({
  selected,
  onSelect,
  radio = false,
}: {
  selected: ChatFilter;
  onSelect: (filter: ChatFilter) => void;
  radio?: boolean;
}) {
  const t = useT();
  return (
    <div role="group" aria-label={t("chats.filters")} className="ui-chips chat-filter-chips" data-testid="list-filters">
      {chatFilters.filter((filter) => radio || filter !== "radio").map((filter) => (
        <button
          key={filter}
          type="button"
          aria-pressed={filter === selected}
          data-testid={`list-filter-${filter}`}
          onClick={() => onSelect(filter)}
        >
          <span>{t(labels[filter])}</span>
        </button>
      ))}
    </div>
  );
}

/** The key of the folders #918 kept on this device, per account: read no more, and removed once. */
export const oldFolderKeyPrefix = "chatFolders.";

let forgotten = false;

/** Removes every account's stored folders, once while the app runs. */
export function forgetOldFolders(storage: Pick<Storage, "length" | "key" | "removeItem"> | undefined = safeLocalStorage()) {
  if (forgotten || !storage) return;
  forgotten = true;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(oldFolderKeyPrefix)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage that cannot be read holds nothing to remove.
  }
}

/** For tests: forget again. */
export function resetForgetOldFolders() {
  forgotten = false;
}

function safeLocalStorage(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}
