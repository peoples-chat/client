// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/NavigationState.swift,
// whitenoise-ios/whitenoise-ios/Core/LocalNotificationSuppressionPolicy.swift (the visible chat) and
// whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Navigation.swift (selectChat, showSettings, toggleChatList)
// Where the user is inside the app. The same state draws the stack of a phone and the columns of a desktop.

export const sections = ["chats", "calls", "settings"] as const;
export type Section = (typeof sections)[number];

export interface VisibleChat {
  accountRef: string;
  groupIdHex: string;
}

export interface PendingChat {
  groupIdHex: string;
  /** The account it belongs to; `null` is the active one. */
  accountRef: string | null;
  messageIdHex: string | null;
}

export interface ChatRequest {
  groupIdHex: string;
  accountRef?: string;
  messageIdHex?: string;
}

/** A message to bring on screen once its chat is open. */
export interface MessageTarget {
  groupIdHex: string;
  messageIdHex: string;
}

export interface NavigationState {
  section: Section;
  /** What is open in each section: a chat, a person called, a settings page. */
  items: Readonly<Record<Section, string | null>>;
  /** Whether the details beside it are open. */
  details: Readonly<Record<Section, boolean>>;
  /** The page an open item was reached from, such as Advanced for Relays and servers; back leads there. */
  within: Readonly<Record<Section, string | null>>;
  /**
   * The pages an open item was reached through, the first nearest the list; `within` is the last. Back leads to each in
   * turn (Relays and servers → Advanced → the home, #530).
   */
  trail: Readonly<Record<Section, readonly string[]>>;
  /** The list that Settings were opened from, and where back from them leads. */
  root: Section;
  /** Undoes the view chosen in the list on screen, such as the filter Groups; `null` while it shows what it starts with. */
  resetList: (() => void) | null;
  listVisible: boolean;
  activeAccountRef: string | null;
  pendingProfile: string | null;
  pendingChat: PendingChat | null;
  messageTarget: MessageTarget | null;
  visibleChat: VisibleChat | null;
  appActive: boolean;
}

const nothingOpen: NavigationState["items"] = { chats: null, calls: null, settings: null };
const noDetails: NavigationState["details"] = { chats: false, calls: false, settings: false };
const notWithin: NavigationState["within"] = nothingOpen;
const noTrail: NavigationState["trail"] = { chats: [], calls: [], settings: [] };

export type Level = "list" | "pane" | "details";

/** The topmost screen of the section. */
export function levelOf({ section, items, details }: NavigationState): Level {
  if (items[section] === null) return "list";
  return details[section] ? "details" : "pane";
}

/** How many screens of a phone's stack lie below this one. Settings are opened from a root list. */
export function depthOf(state: NavigationState): number {
  const level = levelOf(state);
  const inner = level !== "list" ? state.trail[state.section].length : 0;
  return (state.section === "settings" ? 1 : 0) + { list: 0, pane: 1, details: 2 }[level] + inner;
}

/**
 * How many steps the system's back has on a phone before it leaves the app: the screens, and under them the view chosen in
 * the list and the Calls tab. Chats, unfiltered, are where the app starts. Not `depthOf`: a tab and a filter open no
 * screen, so the focus stays on them.
 */
export function backStepsOf(state: NavigationState): number {
  const calls = state.section === "calls" || (state.section === "settings" && state.root === "calls");
  return depthOf(state) + (state.resetList ? 1 : 0) + (calls ? 1 : 0);
}

export function createNavigation() {
  let state: NavigationState = {
    section: "chats",
    items: nothingOpen,
    details: noDetails,
    within: notWithin,
    trail: noTrail,
    root: "chats",
    resetList: null,
    listVisible: true,
    activeAccountRef: null,
    pendingProfile: null,
    pendingChat: null,
    messageTarget: null,
    visibleChat: null,
    appActive: true,
  };
  const listeners = new Set<() => void>();

  function set(change: Partial<NavigationState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  /** `trail`: the pages it was reached through, as `NavigationState.trail`. */
  function opened(section: Section, id: string | null, trail: readonly string[] = []): Partial<NavigationState> {
    const kept = id === null ? [] : trail;
    return {
      items: { ...state.items, [section]: id },
      // Choosing lands on the thing itself, also when it was open with its details.
      details: { ...state.details, [section]: false },
      within: { ...state.within, [section]: kept.at(-1) ?? null },
      trail: { ...state.trail, [section]: kept },
      messageTarget: null,
    };
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Another section, as it was left. */
    showSection(section: Section) {
      // The list is how one gets around the settings.
      set({
        section,
        root: section === "settings" ? state.root : section,
        listVisible: state.listVisible || section === "settings",
      });
    },

    /** The chat list with no chat open, in view also where it was hidden (#518: after switching profile). */
    showChatList() {
      set({ ...opened("chats", null), section: "chats", root: "chats", listVisible: true });
    },

    /** Opens something in the current section; `within` is the page it was reached from, where back leads. */
    select(id: string, within: string | null = null) {
      const { section } = state;
      // Opened from the page in view, back leads to it and on to where it was reached from (Relays and servers →
      // Advanced → the home, #530).
      const before = within !== null && state.items[section] === within ? state.trail[section] : [];
      set(opened(section, id, within === null ? [] : [...before, within]));
    },

    setDetails(shown: boolean) {
      set({ details: { ...state.details, [state.section]: shown } });
    },

    /** The list shows a chosen view that back undoes with `reset`, or with `null` what it starts with. */
    setResetList(reset: (() => void) | null) {
      if (reset !== state.resetList) set({ resetList: reset });
    },

    /** One step back on a phone, as `backStepsOf` counts them. False at the root. */
    back(): boolean {
      const level = levelOf(state);
      if (level === "details") set({ details: { ...state.details, [state.section]: false } });
      else if (level === "pane") {
        const trail = state.trail[state.section];
        set(opened(state.section, trail.at(-1) ?? null, trail.slice(0, -1)));
      } else if (state.resetList) {
        const { resetList } = state;
        set({ resetList: null });
        resetList();
      } else if (state.section === "settings") set({ section: state.root });
      else if (state.section === "calls") set({ section: "chats", root: "chats" });
      else return false;
      return true;
    },

    /** The account left the chat, so it is not open any more, whatever section the user is in now. */
    closeChat(groupIdHex: string, accountRef: string | null) {
      if (state.items.chats !== groupIdHex || state.activeAccountRef !== accountRef) return;
      set(opened("chats", null));
    },

    toggleList() {
      set({ listVisible: !state.listVisible });
    },

    presentProfile(npub: string) {
      set({ pendingProfile: npub });
    },
    clearPendingProfile() {
      set({ pendingProfile: null });
    },

    /** Asks for a chat to be opened. Answers the account to make active, if one is named. */
    presentChat({ groupIdHex, accountRef, messageIdHex }: ChatRequest): string | null {
      const account = accountRef || null;
      set({ pendingChat: { groupIdHex, accountRef: account, messageIdHex: messageIdHex?.trim() || null } });
      return account;
    },
    clearPendingChat() {
      set({ pendingChat: null });
    },

    /** Opens the chat that was asked for, once its account is the active one. */
    openPendingChat() {
      const { pendingChat } = state;
      if (!pendingChat) return;
      const { groupIdHex, accountRef, messageIdHex } = pendingChat;
      if (accountRef !== null && accountRef !== state.activeAccountRef) return;
      set({
        ...opened("chats", groupIdHex),
        section: "chats",
        root: "chats",
        pendingChat: null,
        messageTarget: messageIdHex === null ? null : { groupIdHex, messageIdHex },
      });
    },
    /** The chat has the message on screen, or cannot show it. */
    clearMessageTarget() {
      set({ messageTarget: null });
    },

    /** Nothing of one account stays open in another. */
    accountChanged(activeAccountRef: string | null) {
      if (activeAccountRef === state.activeAccountRef) return;
      set({
        activeAccountRef,
        items: nothingOpen,
        details: noDetails,
        within: notWithin,
        trail: noTrail,
        messageTarget: null,
      });
    },

    /** The main screens are gone. They start afresh when they come back. */
    reset() {
      set({
        section: "chats",
        root: "chats",
        resetList: null,
        items: nothingOpen,
        details: noDetails,
        within: notWithin,
        trail: noTrail,
        listVisible: true,
        messageTarget: null,
      });
    },

    beginViewingChat(groupIdHex: string): VisibleChat | null {
      if (state.activeAccountRef === null) return null;
      const visibleChat = { accountRef: state.activeAccountRef, groupIdHex };
      set({ visibleChat });
      return visibleChat;
    },
    /** Ends the view of that chat only: the next one can begin before this one ends. */
    endViewingChat({ accountRef, groupIdHex }: VisibleChat) {
      const { visibleChat } = state;
      if (visibleChat?.accountRef === accountRef && visibleChat.groupIdHex === groupIdHex) set({ visibleChat: null });
    },
    setAppActive(appActive: boolean) {
      set({ appActive });
    },
    /** Whether the user is looking at the chat a notification is about. */
    isViewingNotificationDestination: (accountRef: string, groupIdHex: string) =>
      state.appActive && state.visibleChat?.accountRef === accountRef && state.visibleChat.groupIdHex === groupIdHex,
  };
}

export type Navigation = ReturnType<typeof createNavigation>;
