// SPDX-License-Identifier: AGPL-3.0-only
// The words of a link's summary and of Sync status (#424, UI spec U35), from what the back end reports.
import { describe, expect, it } from "vitest";
import type { LinkChatProgress, LinkedDeviceChats } from "../../backend/backend";
import { fakeLinkedDevice } from "../../backend/fake";
import { t } from "../../i18n";
import type { DeviceLinksState } from "./store";
import { closedBucket, closedLabel, linkSummary, newDeviceProgress, syncRowSubtitle } from "./syncStatus";

const progress = (change: Partial<LinkChatProgress>): LinkChatProgress => ({
  slotIdHex: "a",
  onNewDevice: true,
  total: 0,
  remaining: 0,
  closed: 0,
  ...change,
});

const chats = (change: Partial<LinkedDeviceChats>): LinkedDeviceChats => ({
  devices: 2,
  chats: [],
  arrived: 0,
  waiting: 0,
  closed: 0,
  ...change,
});

describe("the summary after a link", () => {
  it("brings the chats over with MDK's count while some remain (7.3.4)", () => {
    expect(linkSummary(progress({ total: 12, remaining: 5, closed: 2 }))).toEqual({
      type: "bringing",
      done: 7,
      total: 12,
      closed: 2,
    });
    // A count MDK cannot have meant says none came yet.
    expect(linkSummary(progress({ total: 1, remaining: 3 }))).toMatchObject({ type: "bringing", done: 0 });
  });

  it("says what came over once none remain (7.3.8), and nothing it was not told", () => {
    expect(linkSummary(progress({ total: 12, remaining: 0, closed: 3 }))).toEqual({ type: "cameOver", came: 12, closed: 3 });
    expect(linkSummary(null)).toEqual({ type: "unknown" });
  });

  it("takes the new device's own count, not the approving side's", () => {
    const state = (chatProgress: LinkChatProgress[]) =>
      ({
        devices: [fakeLinkedDevice("me", { isThisDevice: true }), fakeLinkedDevice("other")],
        snapshot: { newDevice: null, prompts: [], moves: [], deviceGroupStalled: false, chatProgress },
      }) as unknown as DeviceLinksState;
    const approving = progress({ slotIdHex: "other", onNewDevice: false, total: 4, remaining: 4 });
    const mine = progress({ slotIdHex: "me", total: 9, remaining: 1 });
    expect(newDeviceProgress(state([approving]))).toBeNull();
    expect(newDeviceProgress(state([approving, mine]))).toBe(mine);
  });

  it("is worded in English first", () => {
    expect(t("devices.bringing-count", { done: 7, total: 12 })).toBe("7 of 12 chats");
    expect(t("devices.came-over-chats", { count: 1 })).toBe("1 chat came over");
    expect(t("devices.not-ready-chats", { count: 3 })).toBe("3 chats aren’t ready for linked devices yet");
  });
});

describe("Sync status", () => {
  it("sums up on Linked devices' row what still waits (7.9.4)", () => {
    expect(syncRowSubtitle(null, t)).toBeNull();
    // Not linked: nothing is measured.
    expect(syncRowSubtitle(chats({ devices: 0 }), t)).toBeNull();
    expect(syncRowSubtitle(chats({ arrived: 4 }), t)).toBe("All chats are on all your devices");
    expect(syncRowSubtitle(chats({ arrived: 4, waiting: 1, closed: 2 }), t)).toBe("1 chat waiting · 2 chats not ready");
  });

  it("sorts a closed chat as Devices settings does, by MDK's reason and the chat's activation", () => {
    expect(closedBucket("chatRelays", "alreadyEnabled")).toBe("missingRelays");
    expect(closedBucket("deviceLimitReached", "alreadyEnabled")).toBe("deviceLimitReached");
    expect(closedBucket("accountDevicesOff", "eligible")).toBe("turningOn");
    expect(closedBucket("accountDevicesOff", "notAdmin")).toBe("turningOn");
    expect(closedBucket("accountDevicesOff", "membersNeedUpdate")).toBe("waitingForUpdates");
    expect(closedBucket("accountDevicesOff", "devicesNeedReplacement")).toBe("waitingForUpdates");
    expect(closedBucket("accountDevicesOff", "deviceLimitExceeded")).toBe("waitingForUpdates");
    expect(closedBucket("accountDevicesOff", "legacyGroup")).toBe("legacy");
  });

  it("says what each closed chat waits for in White Noise's status words", () => {
    expect(closedLabel("accountDevicesOff", "eligible", t)).toBe("Turning on automatically");
    expect(closedLabel("accountDevicesOff", "membersNeedUpdate", t)).toBe("Waiting for updates");
    expect(closedLabel("accountDevicesOff", "devicesNeedReplacement", t)).toBe("Waiting for a device to rejoin");
    expect(closedLabel("accountDevicesOff", "deviceLimitExceeded", t)).toBe("Device limit reached");
    expect(closedLabel("accountDevicesOff", "legacyGroup", t)).toBe("Not supported");
    expect(closedLabel("chatRelays", "alreadyEnabled", t)).toBe("Missing chat servers");
    expect(closedLabel("deviceLimitReached", "alreadyEnabled", t)).toBe("20-device limit reached");
  });
});
