// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { NotificationText } from "../../backend/backend";
import { createFakeBackend, fakePeople } from "../../backend/fake";
import { notificationText, notifyErrorMessage } from "./text";

const alice = { kind: "name", text: "Alice" } as const;
const hi = { kind: "text", text: "hi" } as const;

describe("notificationText", () => {
  it("has the same English sentences as the Rust side's wake collector", () => {
    // The pairs of core/crates/domain/src/notify/text.rs's test.
    const cases: [NotificationText, string][] = [
      [{ key: "appName" }, "peoples.chat"],
      [{ key: "newEncryptedMessage" }, "New encrypted message"],
      [{ key: "groupInvite" }, "Group invite"],
      [{ key: "openToViewInvite" }, "Open peoples.chat to view the invite"],
      [{ key: "invitationTo", group: "Climbers" }, "Request to join Climbers"],
      [{ key: "removedFromChat" }, "You were removed from this chat."],
      [{ key: "nowAdmin" }, "You are now an admin."],
      [{ key: "noLongerAdmin" }, "You are no longer an admin."],
      [{ key: "groupMessage" }, "Group message"],
      [{ key: "groupName", name: "Climbers" }, "Climbers"],
      [{ key: "person", name: { kind: "npub", text: "npub1abc…xyz" } }, "npub1abc…xyz"],
      [{ key: "preview", preview: { kind: "gif" } }, "GIF via GIPHY"],
      [{ key: "preview", preview: { kind: "location" } }, "Location"],
      [{ key: "preview", preview: { kind: "contact" } }, "Contact"],
      [{ key: "senderSaid", sender: { kind: "name", text: "Bo" }, preview: { kind: "contactNamed", text: "Ali" } }, "Bo: Contact: Ali"],
      [{ key: "mentionedYouWith", sender: alice, preview: hi }, "Alice mentioned you: hi"],
      [{ key: "mentionedYou", sender: alice }, "Alice mentioned you"],
      [{ key: "senderSaid", sender: alice, preview: { kind: "sticker" } }, "Alice: Sticker"],
      [{ key: "sentAMessage", sender: { kind: "someone" } }, "Someone sent a message"],
      [{ key: "reactedTo", emoji: "👍", target: hi }, "Reacted 👍 to: “hi”"],
      [{ key: "reacted", emoji: "👍" }, "Reacted 👍"],
      [{ key: "senderReactedTo", sender: alice, emoji: "👍", target: { kind: "sticker" } }, "Alice reacted 👍 to: “Sticker”"],
      [{ key: "senderReacted", sender: alice, emoji: "🔥" }, "Alice reacted 🔥"],
      [{ key: "moreMessages", count: 1 }, "1 more message"],
      [{ key: "moreMessages", count: 9 }, "9 more messages"],
      [{ key: "newMessages", count: 3 }, "3 new messages"],
      [{ key: "byRadio", text: { key: "person", name: alice } }, "Alice · by radio"],
      [{ key: "incomingCall" }, "Incoming call"],
      [{ key: "appVoiceCall" }, "peoples.chat voice call"],
      [{ key: "appVideoCall" }, "peoples.chat video call"],
      [{ key: "contactInRange", name: "Ali" }, "Ali is within radio range"],
      [{ key: "contactInRange", name: null }, "A contact is within radio range"],
      [{ key: "sendByRadio" }, "You can send them short texts by radio while the internet is down."],
    ];
    for (const [text, english] of cases) expect(notificationText(text)).toBe(english);
  });
});

describe("notification choices in the fake back end", () => {
  async function scoped() {
    const { commands } = createFakeBackend();
    const alice = fakePeople[0];
    if (!alice) throw new Error("the fake knows nobody");
    const scope = await commands.activateAccountScope(alice.npub);
    if (scope.status !== "ok") throw new Error("scope");
    return { commands, scopeId: scope.data.scopeId };
  }

  it("starts generic with mentions through a mute, and keeps what is set", async () => {
    const { commands } = await scoped();
    expect(await commands.notificationPreferences()).toEqual({
      status: "ok",
      data: { previewMode: "generic", mentionsBreakThroughMute: true },
    });
    await commands.setNotificationPreviewMode("senderOnly");
    expect(await commands.setMentionsBreakThroughMute(false)).toEqual({
      status: "ok",
      data: { previewMode: "senderOnly", mentionsBreakThroughMute: false },
    });
  });

  it("sets a chat to mentions only, mutes it, and unmuting brings every message back", async () => {
    const { commands, scopeId } = await scoped();
    expect(await commands.chatNotifyMode(scopeId, "AB12")).toEqual({
      status: "ok",
      data: { mode: "all", mutedUntilMs: null, afterMute: "all" },
    });
    expect(await commands.setChatNotifyMode(scopeId, "ab12", "mentionsOnly")).toEqual({
      status: "ok",
      data: { mode: "mentionsOnly", mutedUntilMs: null, afterMute: "mentionsOnly" },
    });
    expect(await commands.setChatNotifyMode(scopeId, "ab12", "nothing")).toEqual({
      status: "ok",
      data: { mode: "nothing", mutedUntilMs: null, afterMute: "all" },
    });
    expect(await commands.setChatNotifyMode(scopeId, "ab12", "all")).toEqual({
      status: "ok",
      data: { mode: "all", mutedUntilMs: null, afterMute: "all" },
    });
  });

  it("refuses a bad id or a closed scope as Rust does", async () => {
    const { commands, scopeId } = await scoped();
    expect(await commands.chatNotifyMode(scopeId, "not hex")).toMatchObject({
      status: "error",
      error: { code: "InvalidHex" },
    });
    expect(await commands.chatNotifyMode("999999", "ab12")).toEqual({
      status: "error",
      error: { code: "scopeClosed" },
    });
  });

  it("words its own errors and leaves the rest to the shared ones", () => {
    expect(notifyErrorMessage({ code: "preferencesUnwritable" })).toBe(
      "Your notification settings couldn’t be saved. Try again.",
    );
    expect(notifyErrorMessage({ code: "preferencesUnavailable" })).toBe(
      "Notification settings aren’t available on this device.",
    );
    expect(notifyErrorMessage({ code: "scopeClosed" })).not.toContain("notification settings");
  });
});
