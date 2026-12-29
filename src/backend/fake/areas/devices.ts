// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime+DeviceLinking.swift,
// and whitenoise-mac/whitenoise-mac/Features/Devices/ClosedChatsViewModel.swift (closed chats with their reasons)
// The refusals are MDK's.
import type {
  DeviceLinkPromptState,
  DeviceLinkRequests,
  DeviceLinkSnapshot,
  LinkedDevice,
  OpenCommandResult,
} from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";
import { type FakeDeviceState, fakeLinkedDeviceChats } from "../devices";
import { bytes, refused, runtimeError, scopedCommands } from "../scoped";

const refusal = (reason: string) => runtimeError(`device group refused: ${reason}`);

/** As `pending` in core/crates/domain/src/identity/devices/requests.rs. */
const waiting = new Set<DeviceLinkPromptState["type"]>([
  "preparing",
  "comparing",
  "competingRequests",
  "rateLimited",
  "cannotLink",
  "updateNewDevice",
  "updateThisDevice",
  "tooManyDevices",
]);

const isUnderWay = ({ newDevice }: DeviceLinkSnapshot) =>
  newDevice !== null && newDevice.type !== "linked" && newDevice.type !== "ended";

export const devices = ((context: FakeContext) => {
  const { accounts, devices: state, runtime } = context;
  const { inScope, inChat } = scopedCommands(context);

  const read = <Data>(scopeId: string, of: (devices: FakeDeviceState) => Data): OpenCommandResult<Data> =>
    inScope(scopeId, false, (account) => ok(of(state.of(account))));

  /** A change of what linking shows, answered with the new snapshot. */
  const link = (scopeId: string, change: (devices: FakeDeviceState) => Partial<DeviceLinkSnapshot> | string) =>
    inScope<DeviceLinkSnapshot>(scopeId, true, (account) => {
      const devices = state.of(account);
      const changed = change(devices);
      if (typeof changed === "string") return refusal(changed);
      const snapshot = { ...devices.snapshot, ...changed };
      state.setDevices(account, { snapshot });
      return ok(snapshot);
    });

  const answer = (
    scopeId: string,
    promptId: string,
    to: (current: DeviceLinkPromptState) => DeviceLinkPromptState | string,
  ) =>
    link(scopeId, ({ snapshot: { prompts } }) => {
      const prompt = prompts.find((known) => known.promptId === promptId);
      if (!prompt) return "unknown_prompt";
      const next = to(prompt.state);
      if (typeof next === "string") return next;
      return { prompts: prompts.map((known) => (known === prompt ? { ...known, state: next } : known)) };
    });

  const change = (
    scopeId: string,
    slotIdHex: string,
    of: (device: LinkedDevice) => Partial<LinkedDevice> | string,
  ) =>
    inScope<null>(scopeId, true, (account) => {
      const { linkedDevices } = state.of(account);
      if (linkedDevices.length === 0) return refusal("no_device_group");
      const device = linkedDevices.find((known) => known.slotIdHex === slotIdHex);
      if (!device) return refusal("unknown_device");
      const changed = of(device);
      if (typeof changed === "string") return refusal(changed);
      const next = linkedDevices.map((known) => (known === device ? { ...known, ...changed } : known));
      state.setDevices(account, { linkedDevices: next });
      return ok(null);
    });

  return {
    deviceLinkSnapshot: async (scopeId) => read(scopeId, (devices) => devices.snapshot),
    deviceLinkRequests: async () => {
      if (runtime.state().phase !== "running") return refused({ code: "runtimeUnavailable" });
      const requests: DeviceLinkRequests[] = [];
      for (const { accountIdHex, signedOut } of accounts.list().accounts) {
        const { prompts } = state.of(accountIdHex).snapshot;
        const promptIds = prompts.filter((prompt) => waiting.has(prompt.state.type)).map((prompt) => prompt.promptId);
        if (!signedOut && promptIds.length > 0) requests.push({ accountIdHex, promptIds });
      }
      return ok(requests.sort((a, b) => (a.accountIdHex < b.accountIdHex ? -1 : 1)));
    },
    startDeviceLink: async (scopeId) =>
      link(scopeId, ({ snapshot }) =>
        isUnderWay(snapshot) ? "pairing_in_progress" : { newDevice: { type: "waitingForAnswer" } },
      ),
    resetDeviceGroupForRepair: async (scopeId) =>
      inScope<DeviceLinkSnapshot>(scopeId, true, (account) => {
        const devices = state.of(account);
        if (devices.linkedDevices.length === 0) return refusal("no_device_group");
        const snapshot = { ...devices.snapshot, deviceGroupStalled: false };
        state.setDevices(account, { snapshot, linkedDevices: [] });
        return ok(snapshot);
      }),
    confirmDeviceLinkMatch: async (scopeId) =>
      link(scopeId, ({ snapshot }) =>
        snapshot.newDevice?.type === "comparing"
          ? { newDevice: { type: "waitingForOtherDevice" } }
          : "no_link_in_progress",
      ),
    cancelDeviceLink: async (scopeId) =>
      link(scopeId, ({ snapshot }) =>
        isUnderWay(snapshot) ? { newDevice: { type: "ended", reason: "cancelled" } } : "no_link_in_progress",
      ),
    linkDevice: async (scopeId, promptId, { label }) =>
      answer(scopeId, promptId, (current) => {
        if (label.trim() === "" || bytes(label.trim()) > 64) return "label_invalid";
        return current.type === "comparing" ? { type: "linking" } : "link_unavailable";
      }),
    declineDeviceLink: async (scopeId, promptId) =>
      link(scopeId, ({ snapshot: { prompts } }) =>
        prompts.some((prompt) => prompt.promptId === promptId)
          ? { prompts: prompts.filter((prompt) => prompt.promptId !== promptId) }
          : "unknown_prompt",
      ),
    dismissDeviceGroupMoveSibling: async (scopeId, moveId, slotIdHex) =>
      link(scopeId, ({ snapshot: { moves } }) =>
        moves.some((move) => move.moveId === moveId)
          ? {
              moves: moves.map((move) =>
                move.moveId === moveId
                  ? { ...move, oldSiblings: move.oldSiblings.filter((sibling) => sibling.slotIdHex !== slotIdHex) }
                  : move,
              ),
            }
          : "unknown_move",
      ),
    linkedDevices: async (scopeId) => read(scopeId, (devices) => devices.linkedDevices),
    keyPackageRefreshOverdue: async (scopeId) => read(scopeId, (devices) => devices.keyPackageRefreshOverdue),
    renameLinkedDevice: async (scopeId, slotIdHex, label) =>
      bytes(label.trim()) > 64
        ? inScope(scopeId, true, () => refusal("label_too_long"))
        : change(scopeId, slotIdHex, () => ({ label: label.trim() })),
    updateLinkedDeviceSettings: async (scopeId, slotIdHex, settings) =>
      change(scopeId, slotIdHex, (device) => ({
        addToAllChats: settings.addToAllChats ?? device.addToAllChats,
        bringHistory: settings.bringHistory ?? device.bringHistory,
        keepWhileInactive: settings.keepWhileInactive ?? device.keepWhileInactive,
      })),
    removeLinkedDevice: async (scopeId, slotIdHex) =>
      change(scopeId, slotIdHex, (device) => (device.isThisDevice ? "this_device" : { removalPending: true })),
    removedDeviceLeftoverChats: async (scopeId) => read(scopeId, (devices) => devices.leftoverChats),
    chatsClosedToLinkedDevices: async (scopeId) => read(scopeId, (devices) => devices.chatsClosed),
    linkedDeviceChats: async (scopeId) =>
      read(scopeId, ({ linkedDevices, chats }) => fakeLinkedDeviceChats(linkedDevices, chats)),
    checkLinkedDeviceChats: async (scopeId) =>
      inScope(scopeId, true, (account) => {
        const { chatsAfterCheck } = state.of(account);
        if (chatsAfterCheck) state.setDevices(account, { chats: chatsAfterCheck, chatsAfterCheck: null });
        const { linkedDevices, chats } = state.of(account);
        return ok(fakeLinkedDeviceChats(linkedDevices, chats));
      }),
    accountDevicesActivation: async (scopeId, groupIdHex) =>
      inChat(scopeId, groupIdHex, false, (account, group) => {
        const readiness = state.of(account).readiness[group];
        return readiness ? ok(readiness) : refused({ code: "UnknownGroup", groupIdHex: group });
      }),
    unrecognizedSignIns: async (scopeId) => read(scopeId, (devices) => devices.signIns),
    answerSignIn: async (scopeId, slotIdHex, response) =>
      inScope<null>(scopeId, true, (account) => {
        const { signIns, compromise } = state.of(account);
        const signIn = signIns.find((known) => known.slotIdHex === slotIdHex);
        if (!signIn) return refusal("sign_in_unknown");
        if (response === "notNow") {
          const next = signIns.map((known) => (known === signIn ? { ...known, state: "notNow" as const } : known));
          state.setDevices(account, { signIns: next });
          return ok(null);
        }
        const answeredElsewhere = signIn.state === "linkedElsewhere" || signIn.state === "rejectedElsewhere";
        if (response === "dismiss" && !answeredElsewhere) return refusal("sign_in_unanswered");
        const left = { signIns: signIns.filter((known) => known !== signIn) };
        const warning = { reason: "rejectedSignIn" as const, slotIdHex, keyPackageRefHex: null, occurredAt: 1_700_000_200 };
        state.setDevices(account, response === "reject" ? { ...left, compromise: [...compromise, warning] } : left);
        return ok(null);
      }),
    checkSignIns: async (scopeId) =>
      inScope(scopeId, true, (account) => {
        state.setDevices(account, { signInsChecked: true });
        return ok(state.of(account).signIns);
      }),
    startFresh: async (scopeId) =>
      inScope<null>(scopeId, true, (account) => {
        const { linkedDevices, signIns, signInsChecked } = state.of(account);
        if (linkedDevices.length > 0) return refusal("device_group_exists");
        if (!signInsChecked) return refusal("sign_ins_unchecked");
        const next = signIns.map((known) => (known.beforeThisDevice ? { ...known, state: "notNow" as const } : known));
        state.setDevices(account, { signIns: next, startedFresh: true });
        return ok(null);
      }),
    startedFresh: async (scopeId) =>
      read(scopeId, (devices) => devices.startedFresh && devices.linkedDevices.length === 0),
    chatHistoryImports: async (scopeId) => read(scopeId, (devices) => devices.historyImports),
    compromiseWarning: async (scopeId) => read(scopeId, (devices) => devices.compromise),
    dismissCompromiseWarning: async (scopeId) =>
      inScope<null>(scopeId, true, (account) => {
        state.setDevices(account, { compromise: [] });
        return ok(null);
      }),
  };
}) satisfies FakeArea;
