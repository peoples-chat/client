// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/ChatFolderQuery.kt
// (chatFolderQuery, legacyRuleNode, folderViews, the limits) and core/ChatFolderRules.kt (what a rule matches)
// One folder as the query MDK answers: it matches over every chat in the view before paging, so the folder's list, its
// count and its chip agree. Nothing is matched here.
import type { ChatListCondition, ChatListFilterNode, ChatListView, ChatListViewQuery } from "../../../backend/backend";
import { truncated } from "../../../backend/chatListQuery";
import type { ChatFolderRule } from "./model";

/** MDK's limits on one query: nodes, levels, group ids and bytes of text. */
export const QUERY_MAX_NODES = 64;
export const QUERY_MAX_DEPTH = 8;
export const QUERY_MAX_GROUP_IDS = 500;
export const QUERY_MAX_TEXT_BYTES = 1024;

/** A filter as a tree, before it is flattened into MDK's indexed list. */
type FolderNode =
  | { type: "all" | "any"; children: FolderNode[] }
  | { type: "not"; child: FolderNode }
  | { type: "condition"; condition: ChatListCondition }
  | { type: "groupIds"; groupIds: string[] }
  | { type: "text"; text: string };

const is = (condition: ChatListCondition): FolderNode => ({ type: "condition", condition });
const not = (child: FolderNode): FolderNode => ({ type: "not", child });
const all = (children: FolderNode[]): FolderNode => ({ type: "all", children });
const any = (children: FolderNode[]): FolderNode => ({ type: "any", children });

/** Keyword text in a folder: room is left in the query for the chip's unread count. */
export const MAX_KEYWORD_BYTES = 512;

/**
 * A rule: its keyword, or every chat when it is only categories, narrowed by each selected category. A rule with neither
 * selects nothing, and the folder holds its chosen chats only.
 */
function ruleNode(rule: ChatFolderRule): FolderNode | null {
  const keyword = rule.keyword?.trim() || null;
  const categories = [
    rule.unreadOnly && is("unread"),
    rule.unreadMentionsOnly && is("mention"),
    rule.pinnedOnly && is("pinned"),
    // Not direct rather than group, so that a chat whose kind is not known yet stays with the groups.
    rule.groupsOnly && not(is("direct")),
    rule.directChatsOnly && is("direct"),
  ].filter((node): node is FolderNode => node !== false);
  const selects = keyword !== null || rule.includeAll || categories.length > 0 || rule.archivedOnly;
  if (!selects) return null;
  const text: FolderNode[] = keyword === null ? [] : [{ type: "text", text: truncated(keyword, MAX_KEYWORD_BYTES) }];
  const muted = rule.includeMuted ? [] : [not(is("muted"))];
  return all([...text, ...categories, ...muted]);
}

/** Chosen chats in lower case, each once, at most as many as MDK takes. */
function chosenNode(chatIds: readonly string[]): FolderNode | null {
  const ids = [...new Set(chatIds.map((id) => id.trim().toLowerCase()).filter((id) => id !== ""))].sort();
  return ids.length === 0 ? null : { type: "groupIds", groupIds: ids.slice(0, QUERY_MAX_GROUP_IDS) };
}

function flatten(root: FolderNode): ChatListFilterNode[] {
  const out: ChatListFilterNode[] = [];
  const emit = (node: FolderNode): number => {
    const index = out.length;
    out.push({ type: "all", children: [] });
    switch (node.type) {
      case "all":
      case "any":
        out[index] = { type: node.type, children: node.children.map(emit) };
        break;
      case "not":
        out[index] = { type: "not", child: emit(node.child) };
        break;
      default:
        out[index] = node;
    }
    return index;
  };
  emit(root);
  return out;
}

function depth(node: FolderNode): number {
  if (node.type === "all" || node.type === "any") return 1 + Math.max(0, ...node.children.map(depth));
  return node.type === "not" ? 1 + depth(node.child) : 1;
}

/** Whether MDK takes the query, counted as MDK counts. */
export function withinLimits(filter: readonly ChatListFilterNode[], levels: number): boolean {
  const ids = filter.reduce((sum, node) => sum + (node.type === "groupIds" ? node.groupIds.length : 0), 0);
  const encoder = new TextEncoder();
  const text = filter.reduce((sum, node) => sum + (node.type === "text" ? encoder.encode(node.text).length : 0), 0);
  return (
    filter.length <= QUERY_MAX_NODES &&
    levels <= QUERY_MAX_DEPTH &&
    ids <= QUERY_MAX_GROUP_IDS &&
    text <= QUERY_MAX_TEXT_BYTES
  );
}

export interface FolderQuery {
  /** The folder's chats. */
  chats: ChatListViewQuery;
  /** The same, narrowed to chats with an unread badge: the number on its chip. */
  unread: ChatListViewQuery;
}

/**
 * A folder as MDK's query: its chosen chats and every chat its rule matches, as `Any[chosen, rule]`. A folder covers the
 * active chats, or the archived ones for an archived rule. The unchanged Chats default is the whole view.
 */
export function folderQuery(rule: ChatFolderRule | undefined, chatIds: readonly string[]): FolderQuery {
  const view: ChatListView = rule?.archivedOnly ? "archived" : "chats";
  const match = rule ? ruleNode(rule) : null;
  const included = [chosenNode(chatIds), match].filter((node): node is FolderNode => node !== null);
  const whole = match !== null && match.type === "all" && match.children.length === 0;
  const root = any(included);
  return {
    chats: { view, filter: whole ? [] : flatten(root) },
    unread: { view, filter: whole ? flatten(is("unread")) : flatten(all([root, is("unread")])) },
  };
}

/** The levels of a folder's unread query, its deepest one, so that a test can hold it to MDK's limit. */
export function unreadQueryLevels(rule: ChatFolderRule | undefined, chatIds: readonly string[]): number {
  const match = rule ? ruleNode(rule) : null;
  const included = [chosenNode(chatIds), match].filter((node): node is FolderNode => node !== null);
  return depth(all([any(included), is("unread")]));
}
