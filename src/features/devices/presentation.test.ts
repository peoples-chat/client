// SPDX-License-Identifier: AGPL-3.0-only
// The rules of DeviceLinkPresentation.swift and DeviceUnlinkMonitor.swift, as White Noise's own tests say them.
import { describe, expect, it } from "vitest";
import type { DeviceLinkPrompt, DeviceLinkPromptState } from "../../backend/backend";
import { fakeLinkedDevice, fakeLinkCode, fakeSignIn } from "../../backend/fake/devices";
import { t } from "../../i18n";
import {
  answeredElsewhere,
  attentionBanner,
  canDecline,
  canRemove,
  chatCounts,
  chatProgress,
  compromiseDetail,
  detailClientLine,
  deviceIcon,
  deviceName,
  deviceStatus,
  emojiLabel,
  endMessage,
  isInProgress,
  isLabelTooLong,
  isNewSignIn,
  lastActive,
  linkedLine,
  moveSiblings,
  moveTitle,
  needsAttention,
  offersInactiveChoice,
  offersStartFresh,
  openingStep,
  pendingPrompts,
  promptSummary,
  promptToPresent,
  relativeTime,
  shortDate,
  shouldOfferNewDeviceLink,
  siblingMessage,
  signInDetail,
  signInTitle,
  unlinkedAccounts,
  unlinkedMessage,
  validLabel,
  warnsAboutPendingLink,
} from "./presentation";

const now = new Date(1_700_000_000 * 1000);
const locale = "en-US";
const prompt = (promptId: string, state: DeviceLinkPromptState): DeviceLinkPrompt => ({
  promptId,
  slotIdHex: null,
  requestedAt: 1_700_000_000,
  state,
});
const comparing: DeviceLinkPromptState = { type: "comparing", code: fakeLinkCode };

describe("time", () => {
  it("says a time relative to now, as the language does", () => {
    expect(relativeTime(1_700_000_000 - 3 * 86_400, now, locale)).toBe("3 days ago");
    expect(relativeTime(1_700_000_000 + 300, now, locale)).toBe("in 5 minutes");
    expect(relativeTime(1_700_000_000 - 86_400, now, locale)).toBe("yesterday");
  });
});

describe("the new device's steps", () => {
  it("opens on the intro, also after a link that finished", () => {
    expect(openingStep(null)).toEqual({ type: "intro" });
    expect(openingStep({ type: "linked" })).toEqual({ type: "intro" });
    expect(openingStep({ type: "ended", reason: "timedOut" })).toEqual({ type: "intro" });
    expect(openingStep({ type: "waitingForAnswer" })).toEqual({ type: "waitingForAnswer" });
  });

  it("is in progress while MDK runs it, which Cancel ends", () => {
    for (const type of ["waitingForAnswer", "waitingForOtherDevice", "joining"] as const) expect(isInProgress({ type })).toBe(true);
    expect(isInProgress({ type: "comparing", code: fakeLinkCode })).toBe(true);
    for (const step of [{ type: "intro" }, { type: "linked" }, { type: "ended", reason: "cancelled" }] as const) {
      expect(isInProgress(step)).toBe(false);
    }
  });

  it("words every reason a link ended", () => {
    expect(endMessage("cancelled", t)).toBe("Linking was cancelled.");
    expect(endMessage("cancelledElsewhere", t)).toBe("Linking was cancelled on the other device.");
    expect(endMessage("codesDiffer", t)).toBe("The emoji didn’t match, so the devices weren’t linked.");
    expect(endMessage("verificationFailed", t)).toContain("someone else may have your profile key");
    expect(endMessage("timedOut", t)).toBe("Linking took too long and stopped. Try again with both devices open.");
    expect(endMessage("answeredElsewhere", t)).toBe("Another of your devices answered this request.");
    expect(endMessage("cannotLink", t)).toBe("These devices can’t be linked. One of them may need to update peoples.chat.");
    expect(endMessage("rejected", t)).toBe("This sign-in was marked as not you, so it wasn’t linked.");
    expect(endMessage("linkFailed", t)).toBe("Linking didn’t finish. Try again with both devices open.");
  });
});

describe("requests to link", () => {
  it("need attention until they finish; Not Now until the user chose to link", () => {
    expect(needsAttention(comparing)).toBe(true);
    expect(needsAttention({ type: "linking" })).toBe(true);
    expect(canDecline({ type: "linking" })).toBe(false);
    expect(canDecline({ type: "cannotLink", missing: [] })).toBe(true);
    for (const state of [{ type: "linked" }, { type: "ended", reason: "cancelled" }] as const) {
      expect(needsAttention(state)).toBe(false);
      expect(canDecline(state)).toBe(false);
    }
    expect(needsAttention({ type: "addedElsewhere", deviceLabel: "", addedByLabel: "" })).toBe(false);
  });

  it("keeps the one on screen while MDK lists it, else presents the newest not put away", () => {
    const prompts = [prompt("a", comparing), prompt("b", { type: "preparing" }), prompt("c", { type: "linked" })];
    expect(promptToPresent(prompts, null, new Set())).toBe("b");
    expect(promptToPresent(prompts, "c", new Set())).toBe("c");
    expect(promptToPresent(prompts, "gone", new Set(["b"]))).toBe("a");
    expect(promptToPresent(prompts, null, new Set(["a", "b"]))).toBeNull();
  });

  it("lists the waiting ones newest first", () => {
    const prompts = [prompt("a", comparing), prompt("b", { type: "linked" }), prompt("c", { type: "tooManyDevices" })];
    expect(pendingPrompts(prompts).map(({ promptId }) => promptId)).toEqual(["c", "a"]);
  });

  it("says where a request stands", () => {
    const say = (state: DeviceLinkPromptState) => promptSummary(state, t, now, locale);
    expect(say({ type: "rateLimited", retryAt: 1_700_000_600 })).toBe("Too many link requests. Try again in 10 minutes.");
    expect(say({ type: "addedElsewhere", deviceLabel: " ", addedByLabel: "Laptop" })).toBe(
      "Unnamed device was added by Laptop.",
    );
    expect(say({ type: "tooManyDevices" })).toBe("Your profile already has 20 devices. Remove one before linking another.");
    expect(say({ type: "ended", reason: "timedOut" })).toBe(endMessage("timedOut", t));
  });
});

describe("names", () => {
  it("takes up to 64 bytes, trimmed, and nothing blank", () => {
    expect(validLabel("  Laptop  ")).toBe("Laptop");
    expect(validLabel("   ")).toBeNull();
    expect(validLabel("a".repeat(64))).toBe("a".repeat(64));
    expect(validLabel("a".repeat(65))).toBeNull();
    // Bytes, not letters: 16 emoji of four bytes each fit, 17 do not.
    expect(validLabel("🐶".repeat(16))).not.toBeNull();
    expect(isLabelTooLong("🐶".repeat(17))).toBe(true);
    expect(isLabelTooLong(` ${"a".repeat(64)} `)).toBe(false);
  });

  it("shows an unnamed device as what it runs", () => {
    expect(deviceName(fakeLinkedDevice("a", { label: " Work " }), t)).toBe("Work");
    expect(deviceName(fakeLinkedDevice("a", { label: "", platform: "Linux", client: "peoples.chat" }), t)).toBe(
      "Linux · peoples.chat",
    );
    expect(deviceName(fakeLinkedDevice("a", { label: "", platform: "", client: "" }), t)).toBe("Unnamed device");
    expect(deviceName(fakeLinkedDevice("a", { label: "", isThisDevice: true }), t)).toBe("This device");
  });

  it("adds what it runs below a name, unless that is the name", () => {
    expect(detailClientLine(fakeLinkedDevice("a", { label: "Work" }))).toBe("iOS · peoples.chat");
    expect(detailClientLine(fakeLinkedDevice("a", { label: "" }))).toBeNull();
    expect(detailClientLine(fakeLinkedDevice("a", { label: "", isThisDevice: true }))).toBe("iOS · peoples.chat");
  });

  it("picks the icon by the platform", () => {
    expect(deviceIcon(fakeLinkedDevice("a", { platform: "Android" }))).toBe("smartphone");
    expect(deviceIcon(fakeLinkedDevice("a", { platform: "macOS" }))).toBe("computer");
    expect(deviceIcon(fakeLinkedDevice("a", { platform: "" }))).toBe("link");
  });
});

describe("the devices", () => {
  it("say their state, removal first", () => {
    const status = (change: Parameters<typeof fakeLinkedDevice>[1]) => deviceStatus(fakeLinkedDevice("a", change), t);
    expect(status({ removalPending: true, status: "leaving" })).toBe("Removing…");
    expect(status({ status: "leaving" })).toBe("Signing out…");
    expect(status({ status: "moved" })).toBe("Moved to another device list");
    expect(status({ status: "inactive" })).toBe("Inactive");
    expect(status({ inactive: true })).toBe("Not seen for 30 days");
    expect(status({})).toBeNull();
  });

  it("say when they were last heard", () => {
    expect(lastActive(fakeLinkedDevice("a", { isThisDevice: true }), t, now, locale)).toBe("Active now");
    expect(lastActive(fakeLinkedDevice("a", { lastActiveAt: null }), t, now, locale)).toBeNull();
    expect(lastActive(fakeLinkedDevice("a", { lastActiveAt: 1_700_000_000 - 7200 }), t, now, locale)).toBe(
      "Last active 2 hours ago",
    );
  });

  // #974: m-devices' row line, "Linked 3 November, active today".
  it("say when they were linked and last active, as m-devices does", () => {
    const at = (date: string) => Date.parse(date) / 1000;
    const today = new Date(2026, 2, 2, 12, 0);
    const local = (y: number, m: number, d: number, h = 9) => new Date(y, m, d, h).getTime() / 1000;
    const device = (lastActiveAt: number | null) =>
      fakeLinkedDevice("a", { linkedAt: local(2026, 1, 1), lastActiveAt });
    expect(linkedLine(device(local(2026, 2, 2)), t, today, locale)).toBe("Linked February 1, active today");
    expect(linkedLine(device(local(2026, 2, 1, 23)), t, today, locale)).toBe("Linked February 1, active yesterday");
    expect(linkedLine(device(local(2026, 1, 26)), t, today, locale)).toBe("Linked February 1, active 4 days ago");
    expect(linkedLine(device(local(2026, 0, 20)), t, today, locale)).toBe("Linked February 1, active last month");
    expect(linkedLine(device(null), t, today, locale)).toBe("Linked February 1");
    expect(linkedLine(fakeLinkedDevice("a", { isThisDevice: true }), t, today, locale)).toBe("Active now");
    // Another year's date says the year.
    expect(shortDate(at("2025-11-03T12:00:00Z"), today, locale)).toBe("November 3, 2025");
    expect(shortDate(at("2026-11-03T12:00:00Z"), today, "en-GB")).toBe("3 November");
  });

  it("count the chats while some are left, on either side", () => {
    const device = fakeLinkedDevice("a");
    expect(chatProgress(device, [{ slotIdHex: "a", onNewDevice: false, total: 5, remaining: 2, closed: 0 }], t)).toBe(
      "Adding to chats: 3 of 5",
    );
    expect(chatProgress(device, [{ slotIdHex: "a", onNewDevice: true, total: 5, remaining: 5, closed: 0 }], t)).toBe(
      "Joining chats: 0 of 5",
    );
    expect(chatProgress(device, [{ slotIdHex: "a", onNewDevice: true, total: 5, remaining: 0, closed: 0 }], t)).toBeNull();
    expect(chatProgress(device, [{ slotIdHex: "a", onNewDevice: true, total: 1, remaining: 2, closed: 0 }], t)).toBeNull();
    expect(chatProgress(device, [], t)).toBeNull();
  });

  it("offer Keep and Remove for MDK's inactive mark only", () => {
    expect(offersInactiveChoice(fakeLinkedDevice("a", { status: "inactive" }))).toBe(true);
    expect(offersInactiveChoice(fakeLinkedDevice("a", { status: "inactive", keepWhileInactive: true }))).toBe(false);
    expect(offersInactiveChoice(fakeLinkedDevice("a", { status: "inactive", isThisDevice: true }))).toBe(false);
    expect(offersInactiveChoice(fakeLinkedDevice("a", { inactive: true }))).toBe(false);
  });

  it("can be removed unless it is this one, or on its way out", () => {
    expect(canRemove(fakeLinkedDevice("a"))).toBe(true);
    expect(canRemove(fakeLinkedDevice("a", { isThisDevice: true }))).toBe(false);
    expect(canRemove(fakeLinkedDevice("a", { removalPending: true }))).toBe(false);
    expect(canRemove(fakeLinkedDevice("a", { status: "leaving" }))).toBe(false);
  });

  it("count the chats that take no other device, and that still hold a removed one", () => {
    expect(chatCounts(0, 0, t)).toEqual([]);
    expect(chatCounts(1, 2, t)).toEqual([
      "1 chat can’t add your other devices.",
      "2 chats still include a device you removed. A chat admin can remove it.",
    ]);
  });
});

describe("sign-ins", () => {
  it("ask about a device that was there before as whether the user still has it", () => {
    expect(signInTitle(fakeSignIn("a"), t)).toBe("New sign-in");
    expect(signInTitle(fakeSignIn("a", { beforeThisDevice: true }), t)).toBe("Signed in before this device");
    expect(signInTitle(fakeSignIn("a", { state: "linkedElsewhere" }), t)).toBe("Linked on another device");
    expect(signInTitle(fakeSignIn("a", { state: "rejectedElsewhere" }), t)).toBe("Marked as not you on another device");
  });

  it("say what it is, when, and whether it signed out", () => {
    const appeared = fakeSignIn("a", { appearedAt: 1_700_000_000 - 3600 });
    expect(signInDetail(appeared, t, now, locale)).toBe("peoples.chat · appeared 1 hour ago");
    const before = fakeSignIn("a", { client: "", beforeThisDevice: true, lastSeenAt: 1_700_000_000 - 86_400 * 2, signedIn: false });
    expect(signInDetail(before, t, now, locale)).toBe("last seen 2 days ago · signed out");
  });

  // #974: only these become the yellow "Was this you?" card; the rest are under Advanced.
  it("ask “Was this you?” when new and unanswered", () => {
    expect(isNewSignIn(fakeSignIn("a"))).toBe(true);
    expect(isNewSignIn(fakeSignIn("a", { beforeThisDevice: true }))).toBe(false);
    expect(isNewSignIn(fakeSignIn("a", { state: "notNow" }))).toBe(false);
    expect(isNewSignIn(fakeSignIn("a", { state: "linkedElsewhere" }))).toBe(false);
    expect(isNewSignIn(fakeSignIn("a", { state: "rejectedElsewhere" }))).toBe(false);
  });

  it("are only dismissed when another device answered", () => {
    expect(answeredElsewhere(fakeSignIn("a", { state: "linkedElsewhere" }))).toBe(true);
    expect(answeredElsewhere(fakeSignIn("a", { state: "notNow" }))).toBe(false);
  });

  it("offer starting fresh before a device group, for earlier sign-ins that wait", () => {
    const earlier = [fakeSignIn("a", { beforeThisDevice: true })];
    expect(offersStartFresh(earlier, false, false)).toBe(true);
    expect(offersStartFresh(earlier, true, false)).toBe(false);
    expect(offersStartFresh(earlier, false, true)).toBe(false);
    expect(offersStartFresh([fakeSignIn("a")], false, false)).toBe(false);
    expect(offersStartFresh([fakeSignIn("a", { beforeThisDevice: true, state: "notNow" })], false, false)).toBe(false);
  });

  // NewDeviceLinkOffer.shouldOffer
  it("offer linking only on the device that just finished setup, not put away, with no link under way", () => {
    const offer = {
      finishedSetupThisLaunch: true,
      dismissed: false,
      signIns: [fakeSignIn("a", { beforeThisDevice: true })],
      hasDeviceGroup: false,
      startedFresh: false,
      newDeviceState: null,
    };
    expect(shouldOfferNewDeviceLink(offer)).toBe(true);
    expect(shouldOfferNewDeviceLink({ ...offer, finishedSetupThisLaunch: false })).toBe(false);
    expect(shouldOfferNewDeviceLink({ ...offer, dismissed: true })).toBe(false);
    expect(shouldOfferNewDeviceLink({ ...offer, newDeviceState: { type: "waitingForAnswer" } })).toBe(false);
    expect(shouldOfferNewDeviceLink({ ...offer, hasDeviceGroup: true })).toBe(false);
    expect(shouldOfferNewDeviceLink({ ...offer, startedFresh: true })).toBe(false);
    expect(shouldOfferNewDeviceLink({ ...offer, signIns: [fakeSignIn("a")] })).toBe(false);
  });
});

describe("the rest", () => {
  it("words the compromise warning's items", () => {
    const item = { reason: "rejectedSignIn" as const, slotIdHex: "a", keyPackageRefHex: null, occurredAt: 1_700_000_000 - 60 };
    expect(compromiseDetail(item, t, now, locale)).toBe("A sign-in marked as not you, 1 minute ago");
    expect(compromiseDetail({ ...item, reason: "foreignOwnSlotKeyPackage" }, t, now, locale)).toBe(
      "A messaging key this device didn’t make, 1 minute ago",
    );
  });

  it("shows a move's old devices that are not asked about, and warns while a link joins", () => {
    const move = {
      moveId: "m",
      state: "joining" as const,
      oldSiblings: [
        { slotIdHex: "a", label: "Laptop", questionSuppressed: true },
        { slotIdHex: "b", label: "Tablet", questionSuppressed: false },
      ],
      overriddenRejectionSlots: [],
    };
    expect(moveSiblings(move).map(({ slotIdHex }) => slotIdHex)).toEqual(["a"]);
    expect(siblingMessage(move.oldSiblings[0] ?? { slotIdHex: "", label: "", questionSuppressed: true }, t)).toBe(
      "Laptop is still in your old device list. Link it from that device.",
    );
    expect(moveTitle("failed", t)).toBe("Couldn’t move to your other device’s list");
    expect(warnsAboutPendingLink(true, [prompt("a", { type: "linking" })])).toBe(true);
    expect(warnsAboutPendingLink(false, [prompt("a", { type: "linking" })])).toBe(false);
    expect(warnsAboutPendingLink(true, [prompt("a", comparing)])).toBe(false);
  });

  it("puts the most urgent item above the chats", () => {
    const base = {
      compromiseWarningCount: 0,
      pendingPromptIds: [] as string[],
      presentedPromptId: null,
      step: { type: "intro" } as const,
      newDeviceFlowVisible: false,
      otherProfileRequest: null,
    };
    const other = { accountIdHex: "b", promptId: "p" };
    expect(attentionBanner(base)).toBeNull();
    expect(attentionBanner({ ...base, otherProfileRequest: other })).toEqual({ type: "otherProfileLinkRequest", request: other });
    const linking = { ...base, step: { type: "waitingForAnswer" } as const, otherProfileRequest: other };
    expect(attentionBanner(linking)).toEqual({ type: "linkingThisDevice" });
    expect(attentionBanner({ ...linking, newDeviceFlowVisible: true })?.type).toBe("otherProfileLinkRequest");
    const requests = { ...linking, pendingPromptIds: ["x", "y"], presentedPromptId: "x" };
    expect(attentionBanner(requests)).toEqual({ type: "linkRequest", promptId: "y" });
    expect(attentionBanner({ ...requests, compromiseWarningCount: 1 })).toEqual({ type: "compromiseWarning" });
  });

  it("names the profile another device unlinked this one from, when it has a name", () => {
    expect(unlinkedMessage("Ada", t)).toBe(
      "Another of your linked devices removed this device from Ada, so it no longer gets updates for that profile. You can delete everything it kept on this device.",
    );
    expect(unlinkedMessage("  ", t)).toBe(
      "Another of your linked devices removed this device, so it no longer gets updates for this profile. You can delete everything this profile kept on this device.",
    );
    expect(
      unlinkedAccounts([
        { accountIdHex: "AB", unlinked: true },
        { accountIdHex: "cd", unlinked: false },
      ]),
    ).toEqual(["ab"]);
  });

  it("speaks each emoji with its place", () => {
    const [first] = fakeLinkCode;
    if (!first) throw new Error("no code");
    expect(emojiLabel(first, 1, 7, t)).toBe("Dog, 1 of 7");
  });
});
