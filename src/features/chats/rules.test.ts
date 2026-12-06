// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests: ChatRowStatusPresentationTests, ChatListSwipeActionTests,
// ChatListViewportTests, MessagePreviewBodyTests and ChatsListProjectionTests.
import { describe, expect, it } from "vitest";
import type { ChatListMessagePreview, PresentedChatRow } from "../../backend/backend";
import { t } from "../../i18n";
import { npubOf } from "../conversation/messages/bech32";
import { leadingActions, looks, menuActions, trailingActions } from "./actions";
import { type ChatSeed, shownChat } from "./fixtures";
import { durationText, groupSystemText } from "./groupSystem";
import {
  avatarSeedOf,
  badgeOf,
  departureOf,
  expiryOf,
  previewOf,
  type RowContext,
  shownMessage,
  statusOf,
  titleOf,
} from "./preview";
import { chatListTime } from "./relativeTime";
import { swipeEnd } from "./SwipeRow";
import { groupName, personName, previewLine, singleLine } from "./text";
import { drawnRange, restoredScroll, visibleAnchor, visibleRange } from "./viewport";

const own = "ab".repeat(32);
const other = "cd".repeat(32);
const now = new Date(2026, 10, 18, 14, 8);
const context: RowContext = { ownAccountIdHex: own, now, locale: "en", t, blockedAccountIds: new Set() };
const preview = (seed: Omit<ChatSeed, "title">) => previewOf(shownChat({ title: "Familien", ...seed }), context);
const text = (message: Partial<ChatListMessagePreview>) => preview({ direct: true, message }).text;

describe("a line of what others wrote", () => {
  it("has one space between words, no invisible characters, and an end", () => {
    const hidden = String.fromCodePoint(0x202e, 0x200b, 0xfeff, 0x7);
    expect(singleLine(`  a\n\tb${hidden}  c `, 50)).toBe("a b c");
    expect(singleLine(`a${String.fromCodePoint(0x200d)}b`, 50)).toBe("ab");
    expect(singleLine(String.fromCodePoint(0x3164, 0x2800), 50)).toBeNull();
    expect(singleLine(null, 50)).toBeNull();
    expect(previewLine("x".repeat(500))).toHaveLength(140);
    expect(personName("x".repeat(500))).toHaveLength(80);
    expect(groupName("x".repeat(500))).toHaveLength(100);
    expect(singleLine("👩🏽é👩🏽", 2)).toBe("👩🏽é");
  });
});

describe("the time of a row", () => {
  const ago = (milliseconds: number) => chatListTime((now.getTime() - milliseconds) / 1000, now, "en", t);
  // The design's rows (m-chats, d-chats): "14:08", "Yesterday", "Monday"; no "now" and no minutes.
  it("is today's time, yesterday, the weekday, then the date", () => {
    const minute = 60_000;
    expect(ago(0)).toMatch(/^2:08\sPM$/);
    expect(ago(59_000)).toMatch(/^2:07\sPM$/);
    expect(ago(-minute)).toMatch(/^2:09\sPM$/);
    expect(ago(5 * minute)).toMatch(/^2:03\sPM$/);
    expect(ago(59 * minute)).toMatch(/^1:09\sPM$/);
    expect(ago(60 * minute)).toMatch(/^1:08\sPM$/);
    expect(ago(14 * 60 * minute)).toMatch(/^12:08\sAM$/);
    expect(ago(15 * 60 * minute)).toBe("Yesterday");
    expect(ago(2 * 24 * 60 * minute)).toBe("Monday");
    expect(ago(8 * 24 * 60 * minute)).toBe("Nov 10");
    expect(ago(400 * 24 * 60 * minute)).toBe("Oct 14, 2025");
  });

  it("is written as the language does", () => {
    const at = now.getTime() / 1000 - 3 * 3600;
    expect(chatListTime(at, now, "da", t)).toBe("11.08");
    expect(chatListTime(now.getTime() / 1000 - 5 * 60, now, "en-GB", t)).toBe("14:03");
  });
});

describe("the title and the picture", () => {
  const title = (seed: Partial<ChatSeed>) => titleOf(shownChat({ title: "Familien", ...seed }), t);
  it("are what MDK selected", () => {
    expect(title({})).toBe("Familien");
    expect(title({ title: " " })).toBe("Unnamed group");
    expect(title({ presentation: { title: { type: "unnamedGroup", memberCount: 3 } } })).toBe("Unnamed group");
    expect(title({ presentation: { title: { type: "unavailableConversation" } } })).toBe("Conversation unavailable");
  });

  it("never show a key as a name", () => {
    expect(title({ title: "npub1xyz", direct: true, presentation: { titleSource: "peerFallback" } })).toBe("Unknown user");
  });

  it("have the person's colour in a direct chat, whatever the picture", () => {
    const avatar = { type: "remoteImage", url: "https://a.example/b", cacheKey: "key" } as const;
    const direct = shownChat({ title: "Astrid", direct: true, presentation: { avatar, avatarSource: "peerProfile" } });
    expect(avatarSeedOf(direct)).toBe(direct.presentation.peerId);
    expect(avatarSeedOf(shownChat({ title: "Familien", presentation: { avatar } }))).toBe("key");
  });
});

describe("the state of a row", () => {
  const of = (row: ChatSeed["row"]) => shownChat({ title: "Familien", message: "Hi", row });

  it("is an invitation before anything unread", () => {
    expect(badgeOf(of({ pendingConfirmation: true, hasUnread: true, unreadCount: 3 }))).toEqual({ kind: "invitation" });
    expect(badgeOf(of({ hasUnread: true, unreadCount: 3 }))).toEqual({ kind: "unread", count: 3 });
    expect(badgeOf(of({ manuallyMarkedUnread: true }))).toEqual({ kind: "unread", count: 0 });
    expect(badgeOf(of({}))).toBeNull();
  });

  it("is an ended membership before a pending leave and an invitation", () => {
    expect(departureOf(of({ selfMembership: "left", leaveRequestPending: true, pendingConfirmation: true }))).toBe("left");
    expect(departureOf(of({ leaveRequestPending: true, pendingConfirmation: true }))).toBe("leaving");
    expect(departureOf(of({ pendingConfirmation: true }))).toBe("pendingInvite");
    expect(departureOf(of({}))).toBeNull();
  });

  it("is said beside the title", () => {
    const label = (row: ChatSeed["row"]) => statusOf(of(row), t)?.label;
    expect(label({ disbanding: true, selfMembership: "left" })).toBe("Ending group…");
    expect(label({ lifecycleState: "disbanded" })).toBe("Group ended");
    expect(label({ leaveRequestPending: true })).toBe("Leaving…");
    expect(label({ selfMembership: "left" })).toBe("Left chat");
    expect(label({ selfMembership: "removed" })).toBe("Removed from chat");
    expect(label({ pendingConfirmation: true })).toBeUndefined();
  });

  it("takes the preview's place when the chat is over", () => {
    expect(preview({ message: "Hi", row: { leaveRequestPending: true } }).text).toBe("Leaving…");
    // The design's words for a group that stays in the list (s-m-chats-requests).
    expect(preview({ message: "Hi", row: { selfMembership: "left" } }).text).toBe("You left");
    expect(preview({ message: "Hi", row: { selfMembership: "removed" } }).text).toBe("You were removed");
    expect(preview({ message: "Hi", row: { selfMembership: "deviceRemoved" } }).text).toBe("You were removed");
  });
});

describe("the preview", () => {
  it("names the sender in a group, and you", () => {
    expect(preview({ message: "Dinner?" })).toEqual({ prefix: "Mor", text: "Dinner?", icon: null });
    expect(preview({ message: { plaintext: "Dinner?", sender: own } })).toEqual({ prefix: "You", text: "Dinner?", icon: null });
    expect(preview({ message: { plaintext: "Dinner?", senderDisplayName: null } }).prefix).toBeNull();
    expect(preview({ direct: true, message: "Dinner?" }).prefix).toBeNull();
  });

  it("is a request, in the design's words, from whoever the row is (5.2.1)", () => {
    const invitation = { preview: { type: "invitation" }, row: { pendingConfirmation: true } } as const;
    expect(preview({ ...invitation, direct: true })).toEqual({ prefix: null, text: "Wants to chat with you", icon: null });
    expect(preview(invitation).text).toBe("Wants to chat with you");
    expect(preview({ message: "Welcome", row: { pendingConfirmation: true } }).text).toBe("Wants to chat with you");
  });

  it("is the draft, or what it holds", () => {
    const draft = { text: " I will\nbe late ", textTruncated: false, attachmentCount: 0, attachmentKind: null };
    expect(preview({ message: "Hi", preview: { type: "draft", draft } }).text).toBe("Draft: I will be late");
    const files = { text: "", textTruncated: false, attachmentCount: 2, attachmentKind: "photo" } as const;
    expect(preview({ message: "Hi", preview: { type: "draft", draft: files } }).text).toBe("Draft: 2 photos");
    const voice = { ...files, attachmentCount: 1, attachmentKind: "audio" } as const;
    expect(preview({ message: "Hi", preview: { type: "draft", draft: voice } }).text).toBe("Draft: Voice message");
  });

  it("says when there is nothing", () => {
    expect(preview({}).text).toBe("No messages yet");
    expect(preview({ message: "Hi", preview: { type: "empty" } }).text).toBe("No messages yet");
    expect(text({ plaintext: "" })).toBe("New message");
    expect(preview({ message: { plaintext: "\n", sender: own } }).text).toBe("You sent a message");
  });

  it("stops showing a message that expired, and its time", () => {
    const seconds = Math.floor(now.getTime() / 1000);
    const message = (retentionExpiresAt: number, retentionSeconds = 60) => ({ plaintext: "Hi", retentionSeconds, retentionExpiresAt });
    const expired = shownChat({ title: "A", message: message(seconds) });
    expect(previewOf(expired, context).text).toBe("Message expired");
    expect(shownMessage(expired, now)).toBeNull();
    const fresh = shownChat({ title: "A", message: message(seconds + 1) });
    expect(previewOf(fresh, context).text).toBe("Hi");
    expect(expiryOf(fresh)).toBe((seconds + 1) * 1000);
    expect(expiryOf(shownChat({ title: "A", message: message(seconds, 0) }))).toBeNull();
  });

  // In the design's words (m-chats: "Photo", "Voice message"), not White Noise's "Image" and "Audio".
  it("names attachments and shows their kind", () => {
    const attached = (attachmentKind: ChatListMessagePreview["attachmentKind"], attachmentCount: number) => {
      const { text: label, icon } = preview({ direct: true, message: { plaintext: "", attachmentKind, attachmentCount } });
      return [label, icon];
    };
    expect(attached("photo", 1)).toEqual(["Photo", "picture"]);
    expect(attached("photo", 3)).toEqual(["3 photos", "picture"]);
    expect(attached("video", 1)).toEqual(["Video", "video"]);
    expect(attached("video", 2)).toEqual(["2 videos", "video"]);
    expect(attached("audio", 1)).toEqual(["Voice message", "mic"]);
    expect(attached("file", 1)).toEqual(["File", "file"]);
    expect(attached("file", 2)).toEqual(["2 files", "file"]);
    expect(attached("mixed", 2)).toEqual(["2 media files", "file"]);
    expect(attached(null, 1)).toEqual(["File", "file"]);
    const caption = preview({ direct: true, message: { plaintext: "The mast", attachmentKind: "photo", attachmentCount: 1 } });
    expect(caption).toEqual({ prefix: null, text: "The mast", icon: "picture" });
  });

  it("says what kind of message it is, and never shows what it cannot", () => {
    expect(text({ deleted: true, plaintext: "secret", attachmentKind: "photo", attachmentCount: 1 })).toBe("This message was deleted");
    expect(text({ deleted: true, deletionSource: "admin" })).toBe("This message was deleted by an admin.");
    expect(text({ kind: 30_023, plaintext: "{}" })).toBe("Unsupported event");
    expect(text({ kind: 1068, plaintext: "Friday\nor Saturday?" })).toBe("Poll: Friday or Saturday?");
    expect(text({ kind: 1068, plaintext: " " })).toBe("Poll");
    expect(text({ kind: 1111, plaintext: "In the thread" })).toBe("In the thread");
    expect(text({ kind: 1201, plaintext: '{"text":" ","preview":"Reading\\nfiles"}' })).toBe("Reading files");
    expect(text({ kind: 1202, plaintext: "not json" })).toBe("New message");
    expect(text({ kind: 1201, plaintext: `{"text":"${"x".repeat(70_000)}"}` })).toBe("New message");
    const sticker = { plaintext: "", sticker: {} as ChatListMessagePreview["sticker"] };
    expect(text(sticker)).toBe("Sticker");
    expect(text({ kind: 1210, plaintext: "{}" })).toBe("Group membership updated");
  });

  // Design audit P3: a shared location or person is drawn as a card in the chat, so the row says what it is.
  it("calls a shared location a location and a shared person a contact, never their link or key", () => {
    const shown = (plaintext: string, seed: Omit<ChatSeed, "title" | "message"> = { direct: true }) =>
      preview({ ...seed, message: { plaintext } });
    const ios = "https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954";
    expect(shown(ios)).toEqual({ prefix: null, text: "Location", icon: "location" });
    expect(shown("Location: https://maps.google.com/maps?q=52.520008,13.404954").text).toBe("Location");
    expect(shown("https://maps.apple.com/?ll=52.5,13.4").text).toBe("Location");
    const npub = npubOf(other);
    expect(shown(`nostr:${npub}`)).toEqual({ prefix: null, text: "Contact", icon: "user", contact: npub });
    expect(shown(npub).contact).toBe(npub);
    // From the user, and in a group with who sent it.
    expect(previewOf(shownChat({ title: "A", direct: true, message: { plaintext: ios, sender: own } }), context)).toEqual({
      prefix: "You",
      text: "Location",
      icon: "location",
    });
    expect(shown(`nostr:${npub}`, {})).toEqual({ prefix: "Mor", text: "Contact", icon: "user", contact: npub });
    // Words with the link or the key are a message like any other.
    expect(shown(`Here: ${ios}`)).toEqual({ prefix: null, text: `Here: ${ios}`, icon: null });
    expect(shown(`Say hi to nostr:${npub}`).contact).toBeUndefined();
    // Not a deleted one, nor a caption.
    expect(text({ plaintext: ios, deleted: true })).toBe("This message was deleted");
    expect(text({ plaintext: ios, attachmentKind: "photo", attachmentCount: 1 })).toBe(ios);
  });

  // ChatsListViewModel.Item.init, BlockedUsersModel.showsBlockedPeerPreview and ChatRow.previewPresentation.
  describe("of a direct chat with somebody blocked", () => {
    const peer = (1).toString(16).padStart(64, "0");
    const blocking = { ...context, blockedAccountIds: new Set([peer]) };
    const shown = (seed: Omit<ChatSeed, "title">) => previewOf(shownChat({ title: "Astrid", ...seed }), blocking);

    it("says so in place of their last message, without its kind", () => {
      expect(shown({ direct: true, message: "Call me" })).toEqual({ prefix: null, text: "You blocked this user", icon: null });
      const photo = { plaintext: "The mast", attachmentKind: "photo", attachmentCount: 1 } as const;
      expect(shown({ direct: true, message: photo })).toEqual({ prefix: null, text: "You blocked this user", icon: null });
      expect(shown({ direct: true, message: { plaintext: "", deleted: true } }).text).toBe("You blocked this user");
    });

    it("compares keys in any case", () => {
      const upper = { ...context, blockedAccountIds: new Set([peer]) };
      const chat = shownChat({ title: "Astrid", direct: true, message: "Hi", presentation: { peerId: peer.toUpperCase() } });
      expect(previewOf(chat, upper).text).toBe("You blocked this user");
    });

    it("leaves a group's row, a person who is not blocked, and what comes before a message", () => {
      expect(shown({ message: { plaintext: "Dinner?", sender: peer } })).toEqual({ prefix: "Mor", text: "Dinner?", icon: null });
      expect(previewOf(shownChat({ title: "B", direct: true, message: "Hi" }, 2), blocking).text).toBe("Hi");
      expect(shown({ direct: true }).text).toBe("No messages yet");
      const draft = { text: "Sorry", textTruncated: false, attachmentCount: 0, attachmentKind: null };
      expect(shown({ direct: true, message: "Hi", preview: { type: "draft", draft } }).text).toBe("Draft: Sorry");
      expect(shown({ direct: true, message: "Hi", row: { selfMembership: "left" } }).text).toBe("You left");
    });

    it("keeps the time of the message", () => {
      const chat = shownChat({ title: "Astrid", direct: true, message: "Hi" });
      expect(shownMessage(chat, now)).not.toBeNull();
    });
  });
});

describe("what happened in a group", () => {
  type Event = NonNullable<ChatListMessagePreview["groupSystem"]>;
  const third = "ef".repeat(32);
  const said = (systemType: string, event: Partial<Event> = {}) =>
    groupSystemText(
      {
        provenance: "authenticatedGroupState",
        systemType,
        text: "",
        actorAccountIdHex: null,
        subjectAccountIdHex: null,
        actorDisplayName: "Mor",
        subjectDisplayName: "Jonas",
        name: null,
        oldName: null,
        oldRetentionSeconds: null,
        newRetentionSeconds: null,
        ...event,
      },
      "",
      context,
    );
  const byMe = { actorAccountIdHex: own };
  const byMor = { actorAccountIdHex: other };
  const me = { subjectAccountIdHex: own };
  const jonas = { subjectAccountIdHex: third };

  it.each([
    ["member_added", "You added Jonas", "Mor added you", "Mor added Jonas", "You were added", "Jonas was added"],
    ["member_removed", "You removed Jonas", "Mor removed you", "Mor removed Jonas", "You were removed", "Jonas was removed"],
    [
      "admin_added",
      "You made Jonas an admin",
      "Mor made you an admin",
      "Mor made Jonas an admin",
      "You were made an admin",
      "Jonas was made an admin",
    ],
    [
      "admin_removed",
      "You removed Jonas as admin",
      "Mor removed you as admin",
      "Mor removed Jonas as admin",
      "You are no longer an admin",
      "Jonas is no longer an admin",
    ],
  ])("%s", (type, iDid, toMe, between, tome, alone) => {
    expect(said(type, { ...byMe, ...jonas })).toBe(iDid);
    expect(said(type, { ...byMor, ...me })).toBe(toMe);
    expect(said(type, { ...byMor, ...jonas })).toBe(between);
    expect(said(type, me)).toBe(tome);
    expect(said(type, jonas)).toBe(alone);
  });

  it("is leaving, a new name or photo, or a timer", () => {
    expect(said("member_left", byMe)).toBe("You left");
    expect(said("member_left", byMor)).toBe("Mor left");
    expect(said("group_renamed", { ...byMe, name: "Home" })).toBe("You changed the group name to Home");
    expect(said("group_renamed", { ...byMor, name: "Home" })).toBe("Mor changed the group name to Home");
    expect(said("group_renamed", { name: "Home" })).toBe("Group renamed to Home");
    expect(said("group_renamed", byMor)).toBe("Group renamed");
    expect(said("group_avatar_changed", byMe)).toBe("You changed the group photo");
    expect(said("group_avatar_changed", byMor)).toBe("Mor changed the group photo");
    expect(said("group_avatar_changed")).toBe("Group avatar changed");
    expect(said("disappearing_timer_changed", { ...byMe, newRetentionSeconds: 0 })).toBe("You turned off disappearing messages");
    expect(said("disappearing_timer_changed", { ...byMor, newRetentionSeconds: 0 })).toBe("Mor turned off disappearing messages");
    expect(said("disappearing_timer_changed", { newRetentionSeconds: 3600 })).toBe("Disappearing messages set to 1 hour");
    expect(said("disappearing_timer_changed", { ...byMor, oldRetentionSeconds: 60, newRetentionSeconds: 604_800 })).toBe(
      "Mor changed disappearing messages from 1 minute to 7 days",
    );
    expect(durationText(90_061, "en")).toBe("1 day, 1 hour");
  });

  it("falls back to the text, and then to the type; a member's claim says nothing", () => {
    expect(said("something_else", { text: " It\nhappened " })).toBe("It happened");
    expect(said("something_else")).toBe("Something else");
    expect(said("member_added", { provenance: "memberAuthored", ...jonas, text: "I am an admin" })).toBeNull();
    expect(said("member_added", { ...jonas, subjectDisplayName: null })).toBe("Unknown user was added");
  });
});

describe("the actions", () => {
  const none: PresentedChatRow["actions"] = {
    canMarkRead: false,
    canMarkUnread: false,
    canPin: false,
    canUnpin: false,
    canMute: false,
    canUnmute: false,
    canArchive: false,
    canRestore: false,
    canStartLeave: false,
    canDeleteLocal: false,
  };
  const chat = (actions: Partial<typeof none>, row: ChatSeed["row"] = {}): PresentedChatRow => ({
    ...shownChat({ title: "Familien", row }),
    actions: { ...none, ...actions },
  });

  it("are what MDK offers, in the order of the swipes", () => {
    const usual = chat({ canMarkUnread: true, canPin: true, canMute: true, canStartLeave: true, canArchive: true });
    expect(leadingActions(usual)).toEqual(["unread", "pin"]);
    expect(trailingActions(usual)).toEqual(["mute", "leave", "archive"]);
    expect(menuActions(usual)).toEqual(["pin", "mute", "unread", "archive", "leave"]);
    const put = chat({ canMarkRead: true, canUnpin: true, canUnmute: true, canRestore: true, canDeleteLocal: true }, { muted: true });
    expect(leadingActions(put)).toEqual(["read", "unpin"]);
    expect(trailingActions(put)).toEqual(["unarchive", "unmute", "delete"]);
    expect(trailingActions(chat({ canStartLeave: true }, { leaveRequestPending: true }))).toEqual([]);
  });

  it("have a name each", () => {
    expect(new Set(Object.values(looks).map(({ title }) => t(title))).size).toBe(Object.keys(looks).length);
  });

  it("end with Leave group for a group the account is in, and Delete chat for a group that is over (#979)", () => {
    const member = chat({ canMute: true, canStartLeave: true, canArchive: true });
    expect(menuActions(member).at(-1)).toBe("leave");
    expect(menuActions(member)).not.toContain("delete");
    expect(t(looks.leave.menuTitle ?? looks.leave.title)).toBe("Leave group");
    for (const over of [{ selfMembership: "left" }, { lifecycleState: "disbanded" }] as const) {
      const ended = chat({ canArchive: true, canDeleteLocal: true }, over);
      expect(menuActions(ended).at(-1)).toBe("delete");
      expect(menuActions(ended)).not.toContain("leave");
    }
    expect(t(looks.delete.menuTitle ?? looks.delete.title)).toBe("Delete chat");
  });

  it("end with Delete chat for a chat of two, which is never left from here (#979)", () => {
    const direct = (actions: Partial<typeof none>, row: ChatSeed["row"] = {}): PresentedChatRow => ({
      ...shownChat({ title: "Astrid Holm", direct: true, row }),
      actions: { ...none, ...actions },
    });
    const usual = direct({ canMute: true, canStartLeave: true, canArchive: true });
    expect(trailingActions(usual)).toEqual(["mute", "delete", "archive"]);
    expect(menuActions(usual).at(-1)).toBe("delete");
    expect(menuActions(usual)).not.toContain("leave");
    // Left already, or still an invitation (which has its own Decline), or on its way out.
    expect(menuActions(direct({ canDeleteLocal: true }, { selfMembership: "left" }))).toEqual(["delete"]);
    expect(menuActions(direct({ canArchive: true }, { pendingConfirmation: true }))).toEqual(["archive"]);
    expect(trailingActions(direct({ canStartLeave: true }, { leaveRequestPending: true }))).toEqual([]);
  });

  it("offer to mark a chat with unread messages as read first, as MDK allows it (ChatListSwipeAction.swift)", () => {
    const unread = chat({ canMarkRead: true, canPin: true }, { hasUnread: true, unreadCount: 2 });
    expect(leadingActions(unread)[0]).toBe("read");
    expect(menuActions(unread)).toContain("read");
    expect(leadingActions(chat({ canMarkUnread: true }))).toEqual(["unread"]);
  });
});

describe("the end of a swipe", () => {
  it("opens from half of the actions on, and does the first when it goes far", () => {
    expect(swipeEnd(0, 390, ["unread", "pin"], ["mute"])).toEqual({ open: null });
    expect(swipeEnd(59, 390, ["unread", "pin"], ["mute"])).toEqual({ open: null });
    expect(swipeEnd(60, 390, ["unread", "pin"], ["mute"])).toEqual({ open: "leading" });
    expect(swipeEnd(-30, 390, ["unread", "pin"], ["mute"])).toEqual({ open: "trailing" });
    expect(swipeEnd(-234, 390, ["unread", "pin"], ["mute", "archive"])).toEqual({ do: "mute" });
    expect(swipeEnd(300, 390, [], ["mute"])).toEqual({ open: null });
  });
});

describe("the viewport", () => {
  const at = (scrollTop: number) => ({ scrollTop, height: 700, rowHeight: 44 });
  const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => String(from + index));

  it("draws the rows on screen and a few around them", () => {
    expect(visibleRange(at(0), 200)).toEqual({ start: 0, end: 16 });
    expect(drawnRange(at(0), 200)).toEqual({ start: 0, end: 22 });
    expect(drawnRange(at(100 * 44), 200)).toEqual({ start: 94, end: 122 });
    expect(drawnRange(at(10_000_000), 5)).toEqual({ start: 0, end: 5 });
    expect(drawnRange(at(-90), 5)).toEqual({ start: 0, end: 5 });
  });

  it("looks at the topmost row on screen", () => {
    expect(visibleAnchor(at(100 * 44), ids(0, 200))).toBe("100");
    expect(visibleAnchor(at(0), [])).toBeUndefined();
  });

  it("keeps the retained row where it is when rows before it leave", () => {
    const anchor = { type: "retained", groupIdHex: "100", index: 50 } as const;
    expect(restoredScroll(at(100 * 44 + 17), ids(0, 200), ids(50, 250), anchor, false)).toBe(50 * 44 + 17);
  });

  it("keeps the row on screen when one leaves between it and an anchor of before", () => {
    const after = ids(0, 200).filter((id) => id !== "90");
    const retained = { type: "retained", groupIdHex: "76", index: 76 } as const;
    expect(restoredScroll(at(100 * 44 + 17), ids(0, 200), after, retained, false)).toBe(99 * 44 + 17);
    // The anchor of before is the one that left.
    const recovered = { type: "recovered", groupIdHex: "91", index: 90 } as const;
    expect(restoredScroll(at(100 * 44 + 17), ids(0, 200), after, recovered, false)).toBe(99 * 44 + 17);
  });

  it("puts the row that takes the place of the one that left in its place", () => {
    const anchor = { type: "recovered", groupIdHex: "101", index: 100 } as const;
    const after = ids(0, 200).filter((id) => id !== "100");
    expect(restoredScroll(at(100 * 44 + 17), ids(0, 200), after, anchor, false)).toBe(100 * 44 + 17);
  });

  it("goes to the top when asked, and when every row it showed left", () => {
    expect(restoredScroll(at(4400), ids(0, 200), ids(0, 200), { type: "top" }, true)).toBe(0);
    expect(restoredScroll(at(4400), ids(0, 200), ids(300, 400), { type: "reset" }, false)).toBe(0);
  });

  it("keeps the row on screen without an anchor, but stays at the very top", () => {
    const moved = ["150", ...ids(0, 150)];
    expect(restoredScroll(at(440), ids(0, 150), moved, { type: "top" }, false)).toBe(484);
    expect(restoredScroll(at(0), ids(0, 150), moved, { type: "top" }, false)).toBeNull();
  });

  it("keeps what is above the first row on screen, as the Archived row (#978)", () => {
    const retained = { type: "retained", groupIdHex: "0", index: 0 } as const;
    expect(restoredScroll(at(-72), ids(0, 150), ids(0, 150), retained, false)).toBe(-72);
  });

  it("leaves it when the row is not in the new window", () => {
    const anchor = { type: "retained", groupIdHex: "100", index: 0 } as const;
    expect(restoredScroll(at(4400), ids(0, 200), ids(300, 400), anchor, false)).toBeNull();
  });
});
