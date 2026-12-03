// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/ChatFolderPreferences.kt
// (ChatFolder, ChatFolderRule, the seeded defaults and their rules) and ui/chats/ChatFolderChipModel.kt (the unfiltered home)
// A chat folder: a name, chats chosen by hand, and an optional rule that adds every chat it matches.

/** Standard chat views, seeded as editable default folders. */
export type SystemFolderKind = "chats" | "unread" | "archived" | "groups";

export const systemFolderKinds: readonly SystemFolderKind[] = ["chats", "unread", "archived", "groups"];

/**
 * `systemKind` marks a folder seeded from a default. It locks nothing: a default is renamed, deleted, moved and given other
 * rules like any folder. It names the label an un-renamed default shows, and which defaults Restore still has to add.
 */
export interface ChatFolder {
  id: string;
  /** Empty for an un-renamed default, which shows its kind's label. */
  name: string;
  description: string;
  order: number;
  systemKind: SystemFolderKind | null;
  showWhenEmpty: boolean;
}

/**
 * The automatic part of a folder. Without a keyword the categories stand alone; with none at all the folder is chosen
 * chats only. Every selected category must match. Muted chats are left out unless `includeMuted`.
 */
export interface ChatFolderRule {
  unreadOnly: boolean;
  includeMuted: boolean;
  keyword: string | null;
  groupsOnly: boolean;
  archivedOnly: boolean;
  unreadMentionsOnly: boolean;
  directChatsOnly: boolean;
  pinnedOnly: boolean;
  includeAll: boolean;
}

export const emptyRule: ChatFolderRule = {
  unreadOnly: false,
  includeMuted: false,
  keyword: null,
  groupsOnly: false,
  archivedOnly: false,
  unreadMentionsOnly: false,
  directChatsOnly: false,
  pinnedOnly: false,
  includeAll: false,
};

/** One account's folders: in order, with the chats chosen for each and their rules. */
export interface FolderState {
  folders: ChatFolder[];
  /** Group ids in lower case, by folder id. */
  membership: Record<string, string[]>;
  rules: Record<string, ChatFolderRule>;
}

// Stable ids, so the chip row can name the defaults without looking them up.
export const systemFolderIds: Record<SystemFolderKind, string> = {
  chats: "system:chats",
  unread: "system:unread",
  archived: "system:archived",
  groups: "system:groups",
};

/** The rule a default is seeded with: what its old fixed filter did. */
export function defaultRuleFor(kind: SystemFolderKind): ChatFolderRule {
  switch (kind) {
    case "chats":
      return { ...emptyRule, includeAll: true, includeMuted: true };
    case "unread":
      return { ...emptyRule, unreadOnly: true, includeMuted: true };
    case "archived":
      return { ...emptyRule, archivedOnly: true, includeMuted: true };
    case "groups":
      return { ...emptyRule, groupsOnly: true, includeMuted: true };
  }
}

/** The defaults, in their first order. Only Chats shows while it is empty. */
export function systemFolders(): ChatFolder[] {
  return systemFolderKinds.map((kind, order) => ({
    id: systemFolderIds[kind],
    name: "",
    description: "",
    order,
    systemKind: kind,
    showWhenEmpty: kind === "chats",
  }));
}

export function seededState(): FolderState {
  const folders = systemFolders();
  return {
    folders,
    membership: {},
    rules: Object.fromEntries(folders.map((folder) => [folder.id, defaultRuleFor(folder.systemKind ?? "chats")])),
  };
}

export const sameRule = (a: ChatFolderRule | undefined, b: ChatFolderRule | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    (Object.keys(emptyRule) as (keyof ChatFolderRule)[]).every((key) => a[key] === b[key]));

/** A rule that selects nothing is no rule: the folder holds its chosen chats only. */
export const isEmptyRule = (rule: ChatFolderRule | undefined): boolean => rule === undefined || sameRule(rule, emptyRule);

/**
 * The unchanged Chats default is the whole list: the chip row shows it in place of an All Chats chip, so there are not
 * two chips for the same thing.
 */
export function isUnfilteredHome(folder: ChatFolder, rule: ChatFolderRule | undefined): boolean {
  return folder.systemKind === "chats" && sameRule(rule, defaultRuleFor("chats"));
}

/** Which defaults are missing, for Restore Default Folders. */
export const missingDefaults = (folders: readonly ChatFolder[]): SystemFolderKind[] =>
  systemFolderKinds.filter((kind) => !folders.some((folder) => folder.systemKind === kind));
