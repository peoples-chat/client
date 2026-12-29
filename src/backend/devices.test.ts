// SPDX-License-Identifier: AGPL-3.0-only
// The devices area of the fake, which answers as core/crates/domain/src/api/devices.rs does.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import type { DeviceLinkPrompt, DevicesPart, EventPayload, LinkedDevice } from "./backend";
import { commandErrorOf } from "./backend";
import { unwrap } from "./call";
import {
  createFakeBackend,
  type FakeLinkedDeviceChat,
  fakeLinkCode,
  fakeLinkedDevice,
  fakePeople,
  fakeSignIn,
} from "./fake";
import { createTauriBackend } from "./tauri";
import { deviceGroupRefusal } from "../i18n/userFacingError";

const [ava, bo] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows too few people");
const account = ava.accountIdHex;
const here = "11".repeat(32);
const phone = "22".repeat(32);

afterEach(() => clearMocks());

async function device() {
  const backend = createFakeBackend();
  const { commands } = backend;
  const { scopeId } = await unwrap(commands.activateAccountScope(account));
  const changed: EventPayload<"devicesChanged">[] = [];
  await backend.listen("devicesChanged", (change) => changed.push(change));
  const parts = () => changed.splice(0).map((change) => change.part);
  const snapshot = () => unwrap(commands.deviceLinkSnapshot(scopeId));
  return { backend, commands, scopeId, parts, snapshot };
}

const prompt = (promptId: string, state: DeviceLinkPrompt["state"]): DeviceLinkPrompt => ({
  promptId,
  slotIdHex: phone,
  requestedAt: 1,
  state,
});

/** Why MDK refused, as the screens read it. */
async function refusal(answer: Promise<{ status: "ok" } | { status: "error"; error: { code: string } }>) {
  const result = await answer;
  if (result.status === "ok") throw new Error("not refused");
  const error = commandErrorOf(result.error);
  return error && deviceGroupRefusal(error);
}

const choices = (label: string) => ({ label, addToAllChats: true, bringHistory: true });

describe("a new device's link", () => {
  it("goes on as both users agree, and is told", async () => {
    const { backend, commands, scopeId, parts, snapshot } = await device();
    expect((await snapshot()).newDevice).toBeNull();
    expect(await refusal(commands.confirmDeviceLinkMatch(scopeId))).toBe("no_link_in_progress");
    expect(await refusal(commands.cancelDeviceLink(scopeId))).toBe("no_link_in_progress");
    expect((await unwrap(commands.startDeviceLink(scopeId))).newDevice).toEqual({ type: "waitingForAnswer" });
    expect(await refusal(commands.startDeviceLink(scopeId))).toBe("pairing_in_progress");
    backend.setDevices(account, {
      snapshot: { ...(await snapshot()), newDevice: { type: "comparing", code: fakeLinkCode } },
    });
    expect((await unwrap(commands.confirmDeviceLinkMatch(scopeId))).newDevice).toEqual({ type: "waitingForOtherDevice" });
    expect(parts()).toEqual(["link", "link", "link"]);
  });

  it("is cancelled, and can start again", async () => {
    const { commands, scopeId } = await device();
    await unwrap(commands.startDeviceLink(scopeId));
    const cancelled = await unwrap(commands.cancelDeviceLink(scopeId));
    expect(cancelled.newDevice).toEqual({ type: "ended", reason: "cancelled" });
    expect((await unwrap(commands.startDeviceLink(scopeId))).newDevice).toEqual({ type: "waitingForAnswer" });
  });
});

describe("another device's request", () => {
  it("is linked with a name once the code is there, or declined", async () => {
    const { backend, commands, scopeId, snapshot } = await device();
    const prompts = [prompt("1", { type: "comparing", code: fakeLinkCode }), prompt("2", { type: "preparing" })];
    backend.setDevices(account, { snapshot: { ...(await snapshot()), prompts } });
    expect(await refusal(commands.linkDevice(scopeId, "3", choices("Phone")))).toBe("unknown_prompt");
    expect(await refusal(commands.linkDevice(scopeId, "1", choices("  ")))).toBe("label_invalid");
    expect(await refusal(commands.linkDevice(scopeId, "1", choices("é".repeat(33))))).toBe("label_invalid");
    expect(await refusal(commands.linkDevice(scopeId, "2", choices("Phone")))).toBe("link_unavailable");
    expect((await unwrap(commands.linkDevice(scopeId, "1", choices("Phone")))).prompts[0]?.state).toEqual({ type: "linking" });
    await unwrap(commands.declineDeviceLink(scopeId, "2"));
    expect((await snapshot()).prompts.map((left) => left.promptId)).toEqual(["1"]);
    expect(await refusal(commands.declineDeviceLink(scopeId, "2"))).toBe("unknown_prompt");
  });

  it("is listed for every signed-in account while it waits for the user", async () => {
    const { backend, commands, snapshot } = await device();
    const empty = await snapshot();
    const states: DeviceLinkPrompt["state"]["type"][] = ["competingRequests", "tooManyDevices", "linking", "linked"];
    const prompts = states.map((type) => prompt(type, { type } as DeviceLinkPrompt["state"]));
    for (const { accountIdHex } of [ava, bo]) backend.setDevices(accountIdHex, { snapshot: { ...empty, prompts } });
    const promptIds = ["competingRequests", "tooManyDevices"];
    expect(await unwrap(commands.deviceLinkRequests())).toEqual([
      { accountIdHex: ava.accountIdHex, promptIds },
      { accountIdHex: bo.accountIdHex, promptIds },
    ]);
    await unwrap(commands.signOut(bo.accountIdHex));
    expect(await unwrap(commands.deviceLinkRequests())).toEqual([{ accountIdHex: ava.accountIdHex, promptIds }]);
  });

  it("can move this device, whose old devices are dismissed one by one", async () => {
    const { backend, commands, scopeId, snapshot } = await device();
    const sibling = (slotIdHex: string) => ({ slotIdHex, label: "Desk", questionSuppressed: true });
    const move = { moveId: "m", state: "made" as const, oldSiblings: [sibling(here), sibling(phone)], overriddenRejectionSlots: [] };
    backend.setDevices(account, { snapshot: { ...(await snapshot()), moves: [move] } });
    const after = await unwrap(commands.dismissDeviceGroupMoveSibling(scopeId, "m", here));
    expect(after.moves).toEqual([{ ...move, oldSiblings: [sibling(phone)] }]);
    expect(await refusal(commands.dismissDeviceGroupMoveSibling(scopeId, "x", here))).toBe("unknown_move");
  });
});

describe("linked devices", () => {
  const linked: LinkedDevice[] = [fakeLinkedDevice(here, { isThisDevice: true, label: "Mac" }), fakeLinkedDevice(phone)];

  it("are named, set and removed", async () => {
    const { backend, commands, scopeId, parts } = await device();
    expect(await unwrap(commands.linkedDevices(scopeId))).toEqual([]);
    expect(await refusal(commands.renameLinkedDevice(scopeId, phone, "x"))).toBe("no_device_group");
    backend.setDevices(account, { linkedDevices: linked });
    expect(await refusal(commands.renameLinkedDevice(scopeId, "ab", "x"))).toBe("unknown_device");
    expect(await refusal(commands.renameLinkedDevice(scopeId, phone, "x".repeat(65)))).toBe("label_too_long");
    await unwrap(commands.renameLinkedDevice(scopeId, phone, " Tablet "));
    await unwrap(commands.updateLinkedDeviceSettings(scopeId, phone, { bringHistory: false }));
    expect(await refusal(commands.removeLinkedDevice(scopeId, here))).toBe("this_device");
    await unwrap(commands.removeLinkedDevice(scopeId, phone));
    expect(await unwrap(commands.linkedDevices(scopeId))).toEqual([
      linked[0],
      { ...linked[1], label: "Tablet", bringHistory: false, removalPending: true },
    ]);
    // As core/crates/domain/src/identity/devices/events.rs: the chats are read again with the devices.
    expect(parts()).toEqual(["devices", "chats", "devices", "chats", "devices", "chats", "devices", "chats"]);
  });

  it("that this one cannot catch up with are reset", async () => {
    const { backend, commands, scopeId, snapshot } = await device();
    expect(await refusal(commands.resetDeviceGroupForRepair(scopeId))).toBe("no_device_group");
    backend.setDevices(account, { linkedDevices: linked, snapshot: { ...(await snapshot()), deviceGroupStalled: true } });
    expect((await unwrap(commands.resetDeviceGroupForRepair(scopeId))).deviceGroupStalled).toBe(false);
    expect(await unwrap(commands.linkedDevices(scopeId))).toEqual([]);
  });

  it("come with what no event tells", async () => {
    const { backend, commands, scopeId, parts } = await device();
    backend.setDevices(account, { chatsClosed: 2, leftoverChats: 1, keyPackageRefreshOverdue: true });
    expect(await unwrap(commands.chatsClosedToLinkedDevices(scopeId))).toBe(2);
    expect(await unwrap(commands.removedDeviceLeftoverChats(scopeId))).toBe(1);
    expect(await unwrap(commands.keyPackageRefreshOverdue(scopeId))).toBe(true);
    expect(parts()).toEqual(["keyPackage"]);
  });

  it("say chat by chat whether every device is in it, and why none can be added", async () => {
    const { backend, commands, scopeId, parts } = await device();
    const nothing = { devices: 0, chats: [], arrived: 0, waiting: 0, closed: 0 };
    backend.setDevices(account, { chats: [{ groupIdHex: "aa", devicesHere: 1 }] });
    expect(await unwrap(commands.linkedDeviceChats(scopeId))).toEqual(nothing);
    const chats: FakeLinkedDeviceChat[] = [
      { groupIdHex: "aa", devicesHere: 2 },
      { groupIdHex: "bb", devicesHere: 1 },
      { groupIdHex: "cc", devicesHere: 1, closed: { reason: "accountDevicesOff", activation: "membersNeedUpdate" } },
      { groupIdHex: "dd", devicesHere: 1, closed: { reason: "chatRelays", activation: "alreadyEnabled" } },
      { groupIdHex: "ee", devicesHere: 1, closed: { reason: "deviceLimitReached", activation: "alreadyEnabled" } },
    ];
    // A third device that is being removed is not waited for.
    const devices = [...linked, fakeLinkedDevice("33".repeat(32), { removalPending: true })];
    backend.setDevices(account, { linkedDevices: devices, chats });
    expect(parts()).toEqual(["chats", "devices", "chats"]);
    expect(await unwrap(commands.linkedDeviceChats(scopeId))).toEqual({
      devices: 2,
      chats: [
        { groupIdHex: "aa", state: { type: "arrived" }, devicesHere: 2 },
        { groupIdHex: "bb", state: { type: "waiting" }, devicesHere: 1 },
        {
          groupIdHex: "cc",
          state: { type: "closed", reason: "accountDevicesOff", activation: "membersNeedUpdate" },
          devicesHere: 1,
        },
        { groupIdHex: "dd", state: { type: "closed", reason: "chatRelays", activation: "alreadyEnabled" }, devicesHere: 1 },
        {
          groupIdHex: "ee",
          state: { type: "closed", reason: "deviceLimitReached", activation: "alreadyEnabled" },
          devicesHere: 1,
        },
      ],
      arrived: 1,
      waiting: 1,
      closed: 3,
    });

    // Checking again brings what the relays had.
    backend.setDevices(account, { chatsAfterCheck: chats.map((chat) => ({ ...chat, devicesHere: 2 })) });
    const checked = await unwrap(commands.checkLinkedDeviceChats(scopeId));
    expect([checked.arrived, checked.waiting, checked.closed]).toEqual([2, 0, 3]);
    expect(parts()).toEqual(["chats"]);
    expect(await unwrap(commands.linkedDeviceChats(scopeId))).toEqual(checked);
  });

  it("say what turning linked devices on in a chat waits on", async () => {
    const { backend, commands, scopeId } = await device();
    const readiness = {
      activation: "membersNeedUpdate" as const,
      ownAccount: "needsUpdate" as const,
      blockingAccounts: [{ accountIdHex: bo.accountIdHex, block: "needsReplacement" as const }],
    };
    backend.setDevices(account, { readiness: { ["ab".repeat(16)]: readiness } });
    expect(await unwrap(commands.accountDevicesActivation(scopeId, "AB".repeat(16)))).toEqual(readiness);
    const unknown = await commands.accountDevicesActivation(scopeId, "cd".repeat(16));
    expect(unknown).toEqual({ status: "error", error: { code: "UnknownGroup", groupIdHex: "cd".repeat(16) } });
    const bad = await commands.accountDevicesActivation(scopeId, "not hex");
    expect(bad.status === "error" && bad.error.code).toBe("InvalidHex");
  });

  it("bring history", async () => {
    const { backend, commands, scopeId, parts } = await device();
    const historyImports = [{ groupIdHex: "ab", state: { type: "receiving" as const, retrying: true } }];
    backend.setDevices(account, { historyImports });
    expect(await unwrap(commands.chatHistoryImports(scopeId))).toEqual(historyImports);
    expect(parts()).toEqual(["historyImports"]);
  });
});

describe("sign-ins", () => {
  it("are answered, and a rejected one raises the warning", async () => {
    const { backend, commands, scopeId, parts } = await device();
    backend.setDevices(account, { signIns: [fakeSignIn(here), fakeSignIn(phone, { state: "linkedElsewhere" })] });
    expect(await unwrap(commands.checkSignIns(scopeId))).toHaveLength(2);
    expect(await refusal(commands.answerSignIn(scopeId, "ab", "notNow"))).toBe("sign_in_unknown");
    expect(await refusal(commands.answerSignIn(scopeId, here, "dismiss"))).toBe("sign_in_unanswered");
    await unwrap(commands.answerSignIn(scopeId, here, "notNow"));
    await unwrap(commands.answerSignIn(scopeId, phone, "dismiss"));
    expect((await unwrap(commands.unrecognizedSignIns(scopeId))).map((signIn) => signIn.state)).toEqual(["notNow"]);
    parts();
    await unwrap(commands.answerSignIn(scopeId, here, "reject"));
    expect(parts()).toEqual(["signIns", "compromise"]);
    expect(await unwrap(commands.unrecognizedSignIns(scopeId))).toEqual([]);
    expect(await unwrap(commands.compromiseWarning(scopeId))).toMatchObject([{ reason: "rejectedSignIn", slotIdHex: here }]);
    await unwrap(commands.dismissCompromiseWarning(scopeId));
    expect(await unwrap(commands.compromiseWarning(scopeId))).toEqual([]);
  });

  it("from before are left by starting fresh, after the first check and while nothing is linked", async () => {
    const { backend, commands, scopeId } = await device();
    const signIns = [fakeSignIn(here, { beforeThisDevice: true }), fakeSignIn(phone)];
    backend.setDevices(account, { signIns, signInsChecked: false });
    expect(await refusal(commands.startFresh(scopeId))).toBe("sign_ins_unchecked");
    await unwrap(commands.checkSignIns(scopeId));
    expect(await unwrap(commands.startedFresh(scopeId))).toBe(false);
    await unwrap(commands.startFresh(scopeId));
    expect(await unwrap(commands.startedFresh(scopeId))).toBe(true);
    expect((await unwrap(commands.unrecognizedSignIns(scopeId))).map((signIn) => signIn.state)).toEqual(["notNow", "prompt"]);
    backend.setDevices(account, { linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true })] });
    expect(await unwrap(commands.startedFresh(scopeId))).toBe(false);
    expect(await refusal(commands.startFresh(scopeId))).toBe("device_group_exists");
  });
});

describe("an unlink", () => {
  it("leaves the active account before it is told", async () => {
    const { backend, commands, scopeId } = await device();
    const told: unknown[] = [];
    await backend.listen("accountsChanged", ({ list }) => told.push(list.accounts[0]?.unlinked));
    await backend.listen("accountScopeChanged", ({ scope }) => told.push(scope));
    await backend.listen("deviceUnlinked", (unlinked) => told.push(unlinked));
    backend.hearUnlink(account);
    expect(told).toEqual([true, null, { accountIdHex: account }]);
    expect(await commands.linkedDevices(scopeId)).toMatchObject({ error: { code: "scopeClosed" } });
  });

  it("of another account leaves the active one", async () => {
    const { backend, commands, scopeId } = await device();
    const scopes: unknown[] = [];
    await backend.listen("accountScopeChanged", (change) => scopes.push(change));
    backend.hearUnlink(bo.accountIdHex);
    expect(scopes).toEqual([]);
    expect((await commands.linkedDevices(scopeId)).status).toBe("ok");
  });
});

describe("the commands", () => {
  it("are for the account that asked, and only a request works while the runtime is suspended", async () => {
    const { backend, commands, scopeId } = await device();
    backend.setRuntimePhase("suspended");
    const unavailable = { error: { code: "runtimeUnavailable" } };
    expect(await commands.deviceLinkSnapshot(scopeId)).toMatchObject(unavailable);
    expect(await commands.deviceLinkRequests()).toMatchObject(unavailable);
    expect((await commands.startDeviceLink(scopeId)).status).toBe("ok");
    backend.setRuntimePhase("running");
    await unwrap(commands.activateAccountScope(bo.accountIdHex));
    expect(await commands.startDeviceLink(scopeId)).toMatchObject({ error: { code: "scopeClosed" } });
  });

  it("send what Rust expects", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const { commands } = createTauriBackend();
    const at = { scopeId: "1" };
    const slot = { ...at, slotIdHex: "ab" };
    await commands.deviceLinkSnapshot("1");
    await commands.deviceLinkRequests();
    await commands.startDeviceLink("1");
    await commands.resetDeviceGroupForRepair("1");
    await commands.confirmDeviceLinkMatch("1");
    await commands.cancelDeviceLink("1");
    await commands.linkDevice("1", "p", choices("Phone"));
    await commands.declineDeviceLink("1", "p");
    await commands.dismissDeviceGroupMoveSibling("1", "m", "ab");
    await commands.linkedDevices("1");
    await commands.keyPackageRefreshOverdue("1");
    await commands.renameLinkedDevice("1", "ab", "Phone");
    await commands.updateLinkedDeviceSettings("1", "ab", { bringHistory: true });
    await commands.removeLinkedDevice("1", "ab");
    await commands.removedDeviceLeftoverChats("1");
    await commands.chatsClosedToLinkedDevices("1");
    await commands.linkedDeviceChats("1");
    await commands.checkLinkedDeviceChats("1");
    await commands.accountDevicesActivation("1", "ab");
    await commands.unrecognizedSignIns("1");
    await commands.answerSignIn("1", "ab", "notNow");
    await commands.checkSignIns("1");
    await commands.startFresh("1");
    await commands.startedFresh("1");
    await commands.chatHistoryImports("1");
    await commands.compromiseWarning("1");
    await commands.dismissCompromiseWarning("1");
    expect(calls).toEqual([
      ["device_link_snapshot", at],
      ["device_link_requests", {}],
      ["start_device_link", at],
      ["reset_device_group_for_repair", at],
      ["confirm_device_link_match", at],
      ["cancel_device_link", at],
      ["link_device", { ...at, promptId: "p", choices: choices("Phone") }],
      ["decline_device_link", { ...at, promptId: "p" }],
      ["dismiss_device_group_move_sibling", { ...slot, moveId: "m" }],
      ["linked_devices", at],
      ["key_package_refresh_overdue", at],
      ["rename_linked_device", { ...slot, label: "Phone" }],
      ["update_linked_device_settings", { ...slot, settings: { bringHistory: true } }],
      ["remove_linked_device", slot],
      ["removed_device_leftover_chats", at],
      ["chats_closed_to_linked_devices", at],
      ["linked_device_chats", at],
      ["check_linked_device_chats", at],
      ["account_devices_activation", { ...at, groupIdHex: "ab" }],
      ["unrecognized_sign_ins", at],
      ["answer_sign_in", { ...slot, response: "notNow" }],
      ["check_sign_ins", at],
      ["start_fresh", at],
      ["started_fresh", at],
      ["chat_history_imports", at],
      ["compromise_warning", at],
      ["dismiss_compromise_warning", at],
    ]);
  });

  it("have typed events", () => {
    expectTypeOf<EventPayload<"devicesChanged">>().toEqualTypeOf<{ accountIdHex: string; part: DevicesPart }>();
    expectTypeOf<EventPayload<"deviceUnlinked">>().toEqualTypeOf<{ accountIdHex: string }>();
  });
});
