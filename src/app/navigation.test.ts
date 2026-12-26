// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-ios/whitenoise-iosTests/AppStatePendingNavigationTests.swift and
// LocalNotificationSuppressionPolicyTests.swift
import { beforeEach, describe, expect, it, vi } from "vitest";
import { backStepsOf, createNavigation, depthOf, levelOf, type Navigation } from "./navigation";

let navigation: Navigation;
beforeEach(() => {
  navigation = createNavigation();
  navigation.accountChanged("account-a");
});

describe("the stack", () => {
  it("goes from the list to the chat and its details, and back one at a time", () => {
    const depths = [depthOf(navigation.state())];
    navigation.select("a");
    depths.push(depthOf(navigation.state()));
    navigation.setDetails(true);
    depths.push(depthOf(navigation.state()));
    expect(depths).toEqual([0, 1, 2]);
    expect([navigation.back(), levelOf(navigation.state())]).toEqual([true, "pane"]);
    expect([navigation.back(), levelOf(navigation.state())]).toEqual([true, "list"]);
    expect(navigation.back()).toBe(false);
  });

  it("shows the chat list with no chat open, from the settings, also where the list was hidden (#518)", () => {
    navigation.select("a");
    navigation.toggleList();
    navigation.showSection("settings");
    navigation.select("appearance");
    navigation.showChatList();
    const { section, items, listVisible } = navigation.state();
    expect([section, items.chats, listVisible]).toEqual(["chats", null, true]);
    expect(levelOf(navigation.state())).toBe("list");
    // The chats are the root: back leads nowhere, not to the settings.
    expect(navigation.back()).toBe(false);
  });

  it("goes back from a page opened within another page to that page, then to the list (#1001)", () => {
    navigation.showSection("settings");
    navigation.select("more");
    navigation.select("notifications", "more");
    expect(depthOf(navigation.state())).toBe(3);
    expect(navigation.state().within.settings).toBe("more");
    navigation.back();
    expect([navigation.state().items.settings, navigation.state().within.settings]).toEqual(["more", null]);
    expect(depthOf(navigation.state())).toBe(2);
    navigation.back();
    expect(navigation.state().items.settings).toBeNull();
  });

  it("goes back through each page a page was reached through, one screen each (a chain of three pages)", () => {
    navigation.showSection("settings");
    navigation.select("privacy");
    navigation.select("advanced", "privacy");
    navigation.select("relays", "advanced");
    const at = () => [navigation.state().items.settings, navigation.state().within.settings, depthOf(navigation.state())];
    expect(at()).toEqual(["relays", "advanced", 4]);
    navigation.back();
    expect(at()).toEqual(["advanced", "privacy", 3]);
    navigation.back();
    expect(at()).toEqual(["privacy", null, 2]);
    navigation.back();
    expect(navigation.state().items.settings).toBeNull();
  });

  it("starts the way back afresh where a page is opened from elsewhere", () => {
    navigation.showSection("settings");
    navigation.select("privacy");
    navigation.select("advanced", "privacy");
    // As openSettingsPage does it: Relays named with its parent, from a page that is not that parent.
    navigation.select("appearance");
    navigation.select("relays", "advanced");
    expect(navigation.state().trail.settings).toEqual(["advanced"]);
    navigation.back();
    expect([navigation.state().items.settings, navigation.state().within.settings]).toEqual(["advanced", null]);
  });

  it("forgets where a page was opened from when another is chosen, or the account changes", () => {
    navigation.showSection("settings");
    navigation.select("keys", "profile");
    navigation.select("appearance");
    expect(navigation.state().within.settings).toBeNull();
    navigation.select("keys", "profile");
    navigation.accountChanged("account-b");
    expect(navigation.state().within.settings).toBeNull();
  });

  it("lands on the chat that was chosen, also again, without its details", () => {
    navigation.select("a");
    navigation.setDetails(true);
    navigation.select("a");
    expect(levelOf(navigation.state())).toBe("pane");
  });

  it("goes back from the settings to the list they were opened from", () => {
    navigation.showSection("calls");
    navigation.showSection("settings");
    expect(depthOf(navigation.state())).toBe(1);
    navigation.select("privacy");
    expect(depthOf(navigation.state())).toBe(2);
    navigation.back();
    expect(navigation.state().section).toBe("settings");
    navigation.back();
    expect(navigation.state().section).toBe("calls");
  });

  it("goes back from Calls to Chats, also through the settings, before it leaves the app (#546)", () => {
    const steps = () => backStepsOf(navigation.state());
    expect(steps()).toBe(0);
    navigation.showSection("calls");
    expect(steps()).toBe(1);
    // The tab opens no screen: the focus stays on it.
    expect(depthOf(navigation.state())).toBe(0);
    navigation.showSection("settings");
    expect(steps()).toBe(2);
    navigation.back();
    expect([navigation.state().section, steps()]).toEqual(["calls", 1]);
    expect(navigation.back()).toBe(true);
    expect([navigation.state().section, steps()]).toEqual(["chats", 0]);
    expect(navigation.back()).toBe(false);
  });

  it("undoes the view chosen in the list after the screens over it, and before the tab (#546)", () => {
    const reset = vi.fn();
    navigation.showSection("calls");
    navigation.setResetList(reset);
    navigation.select("a");
    expect(backStepsOf(navigation.state())).toBe(3);
    navigation.back();
    expect([navigation.state().items.calls, reset.mock.calls.length]).toEqual([null, 0]);
    navigation.back();
    expect([navigation.state().section, reset.mock.calls.length, backStepsOf(navigation.state())]).toEqual(["calls", 1, 1]);
    navigation.back();
    expect(navigation.state().section).toBe("chats");
  });

  it("keeps what is open in a section", () => {
    navigation.select("a");
    navigation.showSection("settings");
    navigation.showSection("chats");
    expect(navigation.state().items.chats).toBe("a");
  });

  it("shows the list for the settings", () => {
    navigation.toggleList();
    navigation.showSection("calls");
    expect(navigation.state().listVisible).toBe(false);
    navigation.showSection("settings");
    expect(navigation.state().listVisible).toBe(true);
  });

  it("starts afresh when the main screens were gone, but keeps what was asked for", () => {
    navigation.showSection("calls");
    navigation.select("a");
    navigation.presentChat({ groupIdHex: "group-a" });
    navigation.reset();
    expect([navigation.state().section, navigation.state().items.calls]).toEqual(["chats", null]);
    expect(navigation.state().pendingChat?.groupIdHex).toBe("group-a");
  });
});

describe("a chat asked for", () => {
  it("names its account and its message", () => {
    expect(navigation.presentChat({ groupIdHex: "group-a", accountRef: "account-b", messageIdHex: "  message-a  " })).toBe(
      "account-b",
    );
    expect(navigation.state().pendingChat).toEqual({
      groupIdHex: "group-a",
      accountRef: "account-b",
      messageIdHex: "message-a",
    });
    navigation.clearPendingChat();
    expect(navigation.state().pendingChat).toBeNull();
  });

  it("has no account and no message when they are empty", () => {
    expect(navigation.presentChat({ groupIdHex: "group-a", accountRef: "", messageIdHex: "  " })).toBeNull();
    expect(navigation.state().pendingChat).toEqual({ groupIdHex: "group-a", accountRef: null, messageIdHex: null });
  });

  it("waits for its account, then opens over anything", () => {
    navigation.presentChat({ groupIdHex: "group-b", accountRef: "account-b", messageIdHex: "message-b" });
    navigation.openPendingChat();
    expect(navigation.state().items.chats).toBeNull();
    navigation.showSection("settings");
    navigation.accountChanged("account-b");
    navigation.openPendingChat();
    const { section, items, pendingChat, messageTarget } = navigation.state();
    expect([section, items.chats, pendingChat]).toEqual(["chats", "group-b", null]);
    expect(messageTarget).toEqual({ groupIdHex: "group-b", messageIdHex: "message-b" });
    navigation.clearMessageTarget();
    expect(navigation.state().messageTarget).toBeNull();
  });
});

it("a profile asked for waits until it is closed", () => {
  navigation.presentProfile("npub1example");
  expect(navigation.state().pendingProfile).toBe("npub1example");
  navigation.clearPendingProfile();
  expect(navigation.state().pendingProfile).toBeNull();
});

it("closes everything of an account when another is active", () => {
  navigation.select("a");
  navigation.setDetails(true);
  navigation.accountChanged("account-a");
  expect(levelOf(navigation.state())).toBe("details");
  navigation.accountChanged("account-b");
  expect(levelOf(navigation.state())).toBe("list");
});

describe("the visible chat", () => {
  it("has the account and ends only for the same chat", () => {
    const route = navigation.beginViewingChat("group-a");
    expect(route).toEqual({ accountRef: "account-a", groupIdHex: "group-a" });
    navigation.endViewingChat({ accountRef: "account-b", groupIdHex: "group-a" });
    expect(navigation.state().visibleChat).toEqual(route);
    if (route) navigation.endViewingChat(route);
    expect(navigation.state().visibleChat).toBeNull();
  });

  it("needs an active account", () => {
    navigation.accountChanged(null);
    expect(navigation.beginViewingChat("group-a")).toBeNull();
  });

  it("is a notification's destination only in front, in its account and group", () => {
    navigation.beginViewingChat("group-a");
    const viewing = navigation.isViewingNotificationDestination;
    expect(viewing("account-a", "group-a")).toBe(true);
    expect(viewing("account-a", "group-b")).toBe(false);
    expect(viewing("account-b", "group-a")).toBe(false);
    navigation.setAppActive(false);
    expect(viewing("account-a", "group-a")).toBe(false);
  });
});
