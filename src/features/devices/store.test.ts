// SPDX-License-Identifier: AGPL-3.0-only
// The store of linked devices over the fake back end: what it reads, which request presents itself, and what each choice
// sends, as DeviceLinkStore.swift does it.
import { describe, expect, it, vi } from "vitest";
import type { AccountItem, DeviceLinkPrompt } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { createFakeBackend, fakeAccount, fakeLinkCode, fakeLinkedDevice, fakePeople, fakeSignIn } from "../../backend/fake";
import { bannerOf, createDeviceLinks, hasDeviceGroup, offersNewDeviceLink, stepOf } from "./store";

const [ava, bo] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows too few people");
const account = ava.accountIdHex;
const here = "11".repeat(32);
const phone = "22".repeat(32);

const prompt = (promptId: string, state: DeviceLinkPrompt["state"]): DeviceLinkPrompt => ({
  promptId,
  slotIdHex: phone,
  requestedAt: 1,
  state,
});
const comparing = { type: "comparing", code: fakeLinkCode } as const;

async function open(accounts: AccountItem[] = [fakeAccount(account, ava?.npub ?? "", "Ava")]) {
  const backend = createFakeBackend();
  backend.setAccounts(accounts);
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(account));
  const links = createDeviceLinks(backend);
  // As DevicesOverlay forwards them, and the session's accounts.
  await backend.listen("devicesChanged", ({ accountIdHex, part }) => void links.changed(accountIdHex, part));
  await links.follow(
    account,
    accounts.filter(({ signedOut }) => !signedOut).map(({ accountIdHex }) => accountIdHex),
  );
  const scope = { scopeId, accountIdHex: account };
  return { backend, links, scope, scopeId };
}

const settled = (check: () => void) => vi.waitFor(check, { timeout: 1000, interval: 5 });

describe("the scope", () => {
  it("is wanted for the active account once MDK says something of its devices, or a request waits", async () => {
    const { backend, links } = await open([
      fakeAccount(account, ava.npub, "Ava"),
      fakeAccount(bo.accountIdHex, bo.npub, "Bo"),
    ]);
    expect(links.state().wanted).toBeNull();
    // Another account's change opens nothing.
    await links.changed(bo.accountIdHex, "signIns");
    expect(links.state().wanted).toBeNull();
    await links.changed(account, "compromise");
    expect(links.state().wanted).toBe(account);

    // A switch starts over; a request that waits for the new active account wants it at once.
    backend.setDevices(bo.accountIdHex, {
      snapshot: { newDevice: null, prompts: [prompt("q1", comparing)], moves: [], deviceGroupStalled: false, chatProgress: [] },
    });
    await links.follow(bo.accountIdHex, [account, bo.accountIdHex]);
    expect(links.state().wanted).toBe(bo.accountIdHex);
    expect(links.state().otherRequests).toEqual([]);
  });

  it("is wanted by a screen that shows the devices", async () => {
    const { links } = await open();
    links.want(account);
    expect(links.state().wanted).toBe(account);
  });
});

describe("reading", () => {
  it("reads every part for the account that is open", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, {
      linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true }), fakeLinkedDevice(phone)],
      signIns: [fakeSignIn("33".repeat(32))],
      keyPackageRefreshOverdue: true,
      chatsClosed: 2,
      leftoverChats: 1,
      historyImports: [{ groupIdHex: "ab", state: { type: "receiving", retrying: false } }],
    });
    await links.bind(scope);
    const state = links.state();
    expect(state.available).toBe(true);
    expect(hasDeviceGroup(state)).toBe(true);
    expect(state.devices?.map(({ slotIdHex }) => slotIdHex)).toEqual([here, phone]);
    expect(state.signIns).toHaveLength(1);
    expect(state.keyPackageRefreshOverdue).toBe(true);
    expect([state.chatsClosedToLinkedDevices, state.leftoverChats]).toEqual([2, 1]);
    expect(state.historyImports.ab).toEqual({ type: "receiving", retrying: false });
  });

  it("reads again what an event names, of this account only", async () => {
    const { backend, links, scope } = await open();
    await links.bind(scope);
    backend.setDevices(account, { compromise: [{ reason: "rejectedSignIn", slotIdHex: phone, keyPackageRefHex: null, occurredAt: 1 }] });
    await settled(() => expect(links.state().compromiseWarning).toHaveLength(1));
    await links.changed(bo?.accountIdHex ?? "", "compromise");
    expect(links.state().compromiseWarning).toHaveLength(1);
  });

  it("shows a first failure, and keeps what it showed after a later one", async () => {
    const { backend, links, scope } = await open();
    backend.fail("linkedDevices", { code: "RuntimeBusy" });
    await links.bind(scope);
    expect(links.state().devicesError).not.toBeNull();
    expect(links.state().devices).toBeNull();
    backend.setDevices(account, { linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true })] });
    await settled(() => expect(links.state().devices).toHaveLength(1));
    expect(links.state().devicesError).toBeNull();
    backend.fail("linkedDevices", { code: "RuntimeBusy" });
    await links.changed(account, "devices");
    expect(links.state().devices).toHaveLength(1);
    expect(links.state().devicesError).toBeNull();
  });

  it("is not available in a build without device groups", async () => {
    const { backend, links, scope } = await open();
    const unsupported = { code: "Runtime", details: "device group refused: pairing_unsupported" } as const;
    backend.fail("deviceLinkSnapshot", unsupported);
    backend.fail("linkedDevices", unsupported);
    await links.bind(scope);
    expect(links.state().available).toBe(false);
    expect(bannerOf(links)).toBeNull();
  });

  it("drops what an earlier account answers after a switch", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, { linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true })] });
    const gate = backend.hold("linkedDevices");
    const binding = links.bind(scope);
    await links.bind(null);
    gate.release();
    await binding;
    expect(links.state().devices).toBeNull();
    expect(links.state().scope).toBeNull();
  });
});

describe("requests to link", () => {
  it("present themselves; one put away stays listed and comes back only when asked", async () => {
    const { backend, links, scope } = await open();
    await links.bind(scope);
    backend.setDevices(account, { snapshot: { ...links.state().snapshot!, prompts: [prompt("p1", comparing)] } });
    await settled(() => expect(links.state().sheet).toEqual({ type: "approve", promptId: "p1" }));
    links.sheetDismissed();
    expect(links.state().sheet).toBeNull();
    // Another change of the same request does not bring it back.
    await links.changed(account, "link");
    expect(links.state().sheet).toBeNull();
    expect(bannerOf(links)).toEqual({ type: "linkRequest", promptId: "p1" });
    links.present({ type: "approve", promptId: "p1" });
    expect(links.state().sheet).toEqual({ type: "approve", promptId: "p1" });
  });

  it("take Add a New Device's place, but never the new device's own flow", async () => {
    const { backend, links, scope } = await open();
    await links.bind(scope);
    links.present({ type: "addDevice" });
    const snapshot = links.state().snapshot!;
    backend.setDevices(account, { snapshot: { ...snapshot, prompts: [prompt("p1", comparing)] } });
    await settled(() => expect(links.state().sheet).toEqual({ type: "approve", promptId: "p1" }));
    links.sheetDismissed();
    links.present({ type: "linkThisDevice" });
    backend.setDevices(account, { snapshot: { ...snapshot, prompts: [prompt("p1", comparing), prompt("p2", comparing)] } });
    await settled(() => expect(links.state().snapshot?.prompts).toHaveLength(2));
    expect(links.state().sheet).toEqual({ type: "linkThisDevice" });
  });

  it("wait behind Link a new device while a link by code runs, and come once it hands over (#1019, 6.7)", async () => {
    const { backend, links, scope } = await open();
    await links.bind(scope);
    links.present({ type: "codeLink" });
    links.holdRequests(true);
    const snapshot = links.state().snapshot!;
    // The link's own pairing request: the devices compare its emoji themselves.
    backend.setDevices(account, { snapshot: { ...snapshot, prompts: [prompt("p1", comparing)] } });
    await settled(() => expect(links.state().snapshot?.prompts).toHaveLength(1));
    expect(links.state().sheet).toEqual({ type: "codeLink" });
    // They could not: the user compares, on the request's own sheet.
    links.holdRequests(false);
    expect(links.state().sheet).toEqual({ type: "approve", promptId: "p1" });
  });

  it("open Link This Device on the account a link by code signed in, once it is bound (6.7 step 5)", async () => {
    const { links, scope } = await open();
    links.compareAfterCodeLink(account);
    expect(links.state().wanted).toBe(account);
    expect(links.state().sheet).toBeNull();
    await links.bind(scope);
    expect(links.state().sheet).toEqual({ type: "linkThisDevice" });
    // Already bound: at once.
    links.sheetDismissed();
    links.compareAfterCodeLink(account);
    expect(links.state().sheet).toEqual({ type: "linkThisDevice" });
  });

  it("stay on screen through their outcome", async () => {
    const { backend, links, scope } = await open();
    await links.bind(scope);
    const snapshot = links.state().snapshot!;
    backend.setDevices(account, { snapshot: { ...snapshot, prompts: [prompt("p1", comparing)] } });
    await settled(() => expect(links.state().sheet?.type).toBe("approve"));
    backend.setDevices(account, { snapshot: { ...snapshot, prompts: [prompt("p1", { type: "linked" })] } });
    await settled(() => expect(links.prompt("p1")?.state.type).toBe("linked"));
    expect(links.state().sheet).toEqual({ type: "approve", promptId: "p1" });
  });

  it("are linked with the user's choices, and this device gets its name once it is listed", async () => {
    const { backend, links, scope, scopeId } = await open();
    await links.bind(scope);
    backend.setDevices(account, { snapshot: { ...links.state().snapshot!, prompts: [prompt("p1", comparing)] } });
    await settled(() => expect(links.prompt("p1")).toBeDefined());
    await links.link("p1", { label: "Laptop", addToAllChats: false, bringHistory: true }, "My phone");
    expect(backend.calls("linkDevice")).toEqual([[scopeId, "p1", { label: "Laptop", addToAllChats: false, bringHistory: true }]]);
    expect(links.prompt("p1")?.state.type).toBe("linking");
    // MDK makes the device group: this device is in it, without a name.
    backend.setDevices(account, {
      linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true, label: "" }), fakeLinkedDevice(phone, { label: "Laptop" })],
    });
    await settled(() => expect(backend.calls("renameLinkedDevice")).toEqual([[scopeId, here, "My phone"]]));
  });

  it("are declined with Not Now", async () => {
    const { backend, links, scope, scopeId } = await open();
    await links.bind(scope);
    backend.setDevices(account, { snapshot: { ...links.state().snapshot!, prompts: [prompt("p1", comparing)] } });
    await settled(() => expect(links.prompt("p1")).toBeDefined());
    await links.decline("p1");
    expect(backend.calls("declineDeviceLink")).toEqual([[scopeId, "p1"]]);
    expect(links.prompt("p1")).toBeUndefined();
  });

  it("of another profile are offered, and reviewed in that profile", async () => {
    const { backend, links, scope } = await open([
      fakeAccount(account, ava.npub, "Ava"),
      fakeAccount(bo.accountIdHex, bo.npub, "Bo"),
    ]);
    backend.setDevices(bo.accountIdHex, { snapshot: { newDevice: null, prompts: [prompt("q1", comparing)], moves: [], deviceGroupStalled: false, chatProgress: [] } });
    await links.bind(scope);
    expect(links.state().otherRequests).toEqual([{ accountIdHex: bo.accountIdHex, promptId: "q1" }]);
    expect(bannerOf(links)).toEqual({ type: "otherProfileLinkRequest", request: { accountIdHex: bo.accountIdHex, promptId: "q1" } });

    // A switch that does not happen keeps it offered.
    await links.reviewOtherRequest({ accountIdHex: bo.accountIdHex, promptId: "q1" }, async () => false);
    expect(links.otherRequest()).not.toBeNull();

    const { scopeId } = await unwrap(backend.commands.activateAccountScope(bo.accountIdHex));
    await links.reviewOtherRequest({ accountIdHex: bo.accountIdHex, promptId: "q1" }, async (id) => {
      await links.bind({ scopeId, accountIdHex: id });
      return true;
    });
    expect(links.state().sheet).toEqual({ type: "approve", promptId: "q1" });
  });
});

describe("the new device", () => {
  it("asks, compares, and cancels", async () => {
    const { backend, links, scope } = await open();
    await links.bind(scope);
    await links.startLink();
    expect(stepOf(links.state()).type).toBe("waitingForAnswer");
    backend.setDevices(account, { snapshot: { ...links.state().snapshot!, newDevice: comparing } });
    await settled(() => expect(stepOf(links.state()).type).toBe("comparing"));
    await links.confirmMatch();
    expect(stepOf(links.state()).type).toBe("waitingForOtherDevice");
    await links.cancelLink();
    expect(stepOf(links.state())).toEqual({ type: "ended", reason: "cancelled" });
    expect(bannerOf(links)).toBeNull();
  });

  it("is in the chat list while its flow is closed", async () => {
    const { links, scope } = await open();
    await links.bind(scope);
    links.present({ type: "linkThisDevice" });
    await links.startLink();
    expect(bannerOf(links)).toBeNull();
    links.sheetDismissed();
    expect(bannerOf(links)).toEqual({ type: "linkingThisDevice" });
  });

  // DeviceLinkStore.swift (offersNewDeviceLink, noteSetupFinished, linkFromNewDeviceOffer).
  it("is offered linking once its setup finished here and an earlier sign-in is found", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, { signIns: [fakeSignIn(phone, { beforeThisDevice: true })] });
    await links.bind(scope);
    // An established device's check also sees earlier sign-ins: without a setup here, nothing is offered.
    expect(offersNewDeviceLink(links.state())).toBe(false);

    links.noteSetupFinished(account);
    expect(links.state().wanted).toBe(account);
    expect(offersNewDeviceLink(links.state())).toBe(true);
    // Not over another sheet.
    links.present({ type: "addDevice" });
    expect(offersNewDeviceLink(links.state())).toBe(false);
    links.sheetDismissed();

    links.linkFromNewDeviceOffer();
    expect(links.state().sheet).toEqual({ type: "linkThisDevice" });
    expect(links.consumeStartsLinkOnPresent()).toBe(true);
    expect(links.consumeStartsLinkOnPresent()).toBe(false);
    links.sheetDismissed();
    expect(offersNewDeviceLink(links.state())).toBe(false);
  });

  it("is offered nothing once put away, nor for another account, nor once it has a device group or started fresh", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, { signIns: [fakeSignIn(phone, { beforeThisDevice: true })] });
    await links.bind(scope);
    links.noteSetupFinished(account);
    links.dismissNewDeviceOffer();
    expect(offersNewDeviceLink(links.state())).toBe(false);

    links.noteSetupFinished(bo.accountIdHex);
    expect(offersNewDeviceLink(links.state())).toBe(false);

    links.noteSetupFinished(account);
    backend.setDevices(account, { linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true })] });
    await settled(() => expect(hasDeviceGroup(links.state())).toBe(true));
    expect(offersNewDeviceLink(links.state())).toBe(false);

    backend.setDevices(account, { linkedDevices: [] });
    await settled(() => expect(hasDeviceGroup(links.state())).toBe(false));
    expect(offersNewDeviceLink(links.state())).toBe(true);
    await links.startFresh();
    expect(offersNewDeviceLink(links.state())).toBe(false);
  });

  it("that is out of sync is reset, then links again", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, {
      linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true })],
      snapshot: { newDevice: null, prompts: [], moves: [], deviceGroupStalled: true, chatProgress: [] },
    });
    await links.bind(scope);
    await links.resetForRepair();
    expect(links.state().snapshot?.deviceGroupStalled).toBe(false);
    expect(links.state().devices).toEqual([]);
    expect(links.state().sheet).toEqual({ type: "linkThisDevice" });
  });
});

describe("the devices", () => {
  it("are renamed, set one setting at a time, and removed", async () => {
    const { backend, links, scope, scopeId } = await open();
    backend.setDevices(account, { linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true }), fakeLinkedDevice(phone)] });
    await links.bind(scope);
    await links.rename(phone, "Work");
    await links.updateSettings(phone, { bringHistory: false });
    expect(backend.calls("updateLinkedDeviceSettings")).toEqual([[scopeId, phone, { bringHistory: false }]]);
    await links.remove(phone);
    const device = links.state().devices?.find(({ slotIdHex }) => slotIdHex === phone);
    expect(device).toMatchObject({ label: "Work", bringHistory: false, addToAllChats: true, removalPending: true });
  });
});

describe("sign-ins", () => {
  it("rejected bring the warning; checking reads them now", async () => {
    const { backend, links, scope, scopeId } = await open();
    backend.setDevices(account, { signIns: [fakeSignIn(phone)] });
    await links.bind(scope);
    await links.answerSignIn(phone, "reject");
    expect(links.state().signIns).toEqual([]);
    expect(links.state().compromiseWarning).toHaveLength(1);
    expect(bannerOf(links)).toEqual({ type: "compromiseWarning" });
    await links.dismissCompromiseWarning();
    expect(links.state().compromiseWarning).toEqual([]);
    await links.checkSignIns();
    expect(backend.calls("checkSignIns")).toEqual([[scopeId]]);
  });

  it("from before this device are left by starting fresh", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, { signIns: [fakeSignIn(phone, { beforeThisDevice: true })] });
    await links.bind(scope);
    await links.startFresh();
    expect(links.state().startedFresh).toBe(true);
    expect(links.state().signIns?.[0]?.state).toBe("notNow");
  });
});

describe("the unlinked notice", () => {
  it("comes once for each profile, one at a time, and at the start for those still here", async () => {
    const { links } = await open();
    links.heardUnlink("AA");
    links.heardUnlink("bb");
    links.heardUnlink("aa");
    expect(links.state().unlinked).toBe("aa");
    links.unlinkedAnswered();
    expect(links.state().unlinked).toBe("bb");
    links.unlinkedAnswered();
    expect(links.state().unlinked).toBeNull();

    const backend = createFakeBackend();
    backend.setAccounts([{ ...fakeAccount(account, ava.npub, "Ava"), signedOut: true, unlinked: true }]);
    const fresh = createDeviceLinks(backend);
    await fresh.remindUnlinked();
    expect(fresh.state().unlinked).toBe(account);
    fresh.unlinkedAnswered();
    // Once each launch.
    await fresh.remindUnlinked();
    expect(fresh.state().unlinked).toBeNull();
  });

  it("of the open account closes what it showed", async () => {
    const { links, scope } = await open();
    await links.bind(scope);
    links.present({ type: "addDevice" });
    links.heardUnlink(account);
    await settled(() => expect(links.state().scope).toBeNull());
    expect(links.state().sheet).toBeNull();
  });

  // whitenoise-mac ContentView.swift (onRemove): a profile left behind raises the notice again.
  it("comes back when deleting the profile did not go through, even after Later", async () => {
    const { links } = await open();
    links.heardUnlink("aa");
    links.unlinkedAnswered();
    links.presentUnlinked("AA");
    expect(links.state().unlinked).toBe("aa");
  });

  // The comment promised it: a profile unlinked while the app ran is reminded of at the next change of the accounts.
  it("is reminded of when the accounts change", async () => {
    const { backend, links } = await open();
    expect(links.state().unlinked).toBeNull();
    backend.setAccounts([
      fakeAccount(account, ava.npub, "Ava"),
      { ...fakeAccount(bo.accountIdHex, bo.npub, "Bo"), signedOut: true, unlinked: true },
    ]);
    await links.accountsChanged();
    expect(links.state().unlinked).toBe(bo.accountIdHex);
  });

  it("goes when its profile is removed", async () => {
    const { links } = await open();
    links.heardUnlink("aa");
    links.heardUnlink("bb");
    links.retireUnlinked("bb");
    links.retireUnlinked("aa");
    expect(links.state().unlinked).toBeNull();
  });
});

describe("sync status (#424, UI spec U35)", () => {
  const twoDevices = [fakeLinkedDevice(here, { isThisDevice: true }), fakeLinkedDevice(phone)];

  it("reads each chat's state with the devices, and again when MDK says the chats changed", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, {
      linkedDevices: twoDevices,
      chatsClosed: 1,
      chats: [
        { groupIdHex: "a1", devicesHere: 2 },
        { groupIdHex: "b2", devicesHere: 1 },
        { groupIdHex: "c3", devicesHere: 1, closed: { reason: "chatRelays", activation: "alreadyEnabled" } },
      ],
    });
    await links.bind(scope);
    const read = links.state().linkedDeviceChats;
    expect(read).toMatchObject({ devices: 2, arrived: 1, waiting: 1, closed: 1 });
    expect(read?.chats.map(({ state }) => state.type)).toEqual(["arrived", "waiting", "closed"]);
    expect(links.state().chatsClosedToLinkedDevices).toBe(1);

    // The waiting chat's other device came: `chats` is told, and read again.
    backend.setDevices(account, {
      chats: [
        { groupIdHex: "a1", devicesHere: 2 },
        { groupIdHex: "b2", devicesHere: 2 },
      ],
    });
    await settled(() => expect(links.state().linkedDeviceChats).toMatchObject({ arrived: 2, waiting: 0, closed: 0 }));
  });

  it("reads the chats one at a time, and once more for what came meanwhile", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, { linkedDevices: twoDevices, chats: [{ groupIdHex: "a1", devicesHere: 1 }] });
    await links.bind(scope);
    const before = backend.calls("linkedDeviceChats").length;
    await Promise.all([1, 2, 3, 4, 5].map(() => links.changed(account, "chats")));
    expect(backend.calls("linkedDeviceChats").length - before).toBe(2);
  });

  it("keeps what it showed when a later read fails", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, { linkedDevices: twoDevices, chats: [{ groupIdHex: "a1", devicesHere: 1 }] });
    await links.bind(scope);
    expect(links.state().linkedDeviceChats?.waiting).toBe(1);
    backend.fail("linkedDeviceChats", { code: "RuntimeBusy" });
    await links.changed(account, "chats");
    expect(links.state().linkedDeviceChats?.waiting).toBe(1);
  });

  it("asks the relays on Check now, and shows what that brought", async () => {
    const { backend, links, scope } = await open();
    backend.setDevices(account, {
      linkedDevices: twoDevices,
      chats: [{ groupIdHex: "a1", devicesHere: 1 }],
      chatsAfterCheck: [{ groupIdHex: "a1", devicesHere: 2 }],
    });
    await links.bind(scope);
    expect(links.state().linkedDeviceChats?.waiting).toBe(1);
    await links.checkChats();
    expect(links.state().linkedDeviceChats).toMatchObject({ arrived: 1, waiting: 0 });
  });

  it("ends a link by code in the summary of the chats, once the account is open", async () => {
    const { links, scope } = await open();
    links.linkedByCode(account);
    expect(links.state().wanted).toBe(account);
    expect(links.state().sheet).toBeNull();
    await links.bind(scope);
    expect(links.state().sheet).toEqual({ type: "linkSummary" });
    links.sheetDismissed();
    // Once: another scope of the account does not bring it back.
    await links.bind(null);
    await links.bind(scope);
    expect(links.state().sheet).toBeNull();
  });

  it("shows the summary at once when the account is open already, but not over another sheet", async () => {
    const { links, scope } = await open();
    await links.bind(scope);
    links.linkedByCode(account);
    expect(links.state().sheet).toEqual({ type: "linkSummary" });
    links.present({ type: "codeLink" });
    links.linkedByCode(account);
    expect(links.state().sheet).toEqual({ type: "codeLink" });
  });
});
