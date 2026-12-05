// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime+DeviceLinking.swift
// The accounts' devices, as MDK keeps them, without the cryptography.
import type {
  ChatHistoryImport,
  CompromiseWarningItem,
  DeviceLinkEmoji,
  DeviceLinkSnapshot,
  DevicesPart,
  LinkedDevice,
  UnrecognizedSignIn,
} from "../backend";
import type { FakeAccountState } from "./accounts";
import type { FakeContext } from "./context";
import type { FakeSubscriptionState } from "./subscriptions";

export interface FakeDeviceState {
  snapshot: DeviceLinkSnapshot;
  linkedDevices: LinkedDevice[];
  signIns: UnrecognizedSignIn[];
  compromise: CompromiseWarningItem[];
  historyImports: ChatHistoryImport[];
  keyPackageRefreshOverdue: boolean;
  chatsClosed: number;
  leftoverChats: number;
  startedFresh: boolean;
  /** Whether the first check for sign-ins is done, before which nobody starts fresh. */
  signInsChecked: boolean;
}

export interface FakeDevices {
  /** Changes what an account's devices are, and emits `devicesChanged` for what is read again. */
  setDevices(accountIdHex: string, change: Partial<FakeDeviceState>): void;
  /** Another device unlinks this one, and MDK tells: the account is left, then `deviceUnlinked` comes. */
  hearUnlink(accountIdHex: string): void;
}

export interface FakeDevicesState extends FakeDevices {
  of(accountIdHex: string): FakeDeviceState;
}

/** The code both screens show. */
export const fakeLinkCode: DeviceLinkEmoji[] = [
  { emoji: "🐶", description: "Dog" },
  { emoji: "🐱", description: "Cat" },
  { emoji: "🦁", description: "Lion" },
  { emoji: "🐎", description: "Horse" },
  { emoji: "🦄", description: "Unicorn" },
  { emoji: "🐷", description: "Pig" },
  { emoji: "🐘", description: "Elephant" },
];

/** One of the account's devices: another one than this, active. */
export function fakeLinkedDevice(slotIdHex: string, change: Partial<LinkedDevice> = {}): LinkedDevice {
  return {
    slotIdHex,
    isThisDevice: false,
    label: "Phone",
    client: "peoples.chat",
    platform: "iOS",
    linkedAt: 1_700_000_000,
    linkedBySlotIdHex: null,
    status: "active",
    addToAllChats: true,
    bringHistory: true,
    keepWhileInactive: false,
    lastActiveAt: 1_700_000_100,
    inactive: false,
    removalPending: false,
    ...change,
  };
}

/** A sign-in that waits for an answer and came after this device. */
export function fakeSignIn(slotIdHex: string, change: Partial<UnrecognizedSignIn> = {}): UnrecognizedSignIn {
  return {
    slotIdHex,
    client: "peoples.chat",
    appearedAt: 1_700_000_000,
    lastSeenAt: 1_700_000_100,
    beforeThisDevice: false,
    signedIn: true,
    state: "prompt",
    linkedBySlotIdHex: null,
    previouslyLinkedHere: false,
    ...change,
  };
}

/** What an event says about. The rest is read with the devices. */
const parts: Partial<Record<keyof FakeDeviceState, DevicesPart>> = {
  snapshot: "link",
  linkedDevices: "devices",
  signIns: "signIns",
  compromise: "compromise",
  keyPackageRefreshOverdue: "keyPackage",
  historyImports: "historyImports",
};

export function createFakeDevices(
  emit: FakeContext["emit"],
  accounts: FakeAccountState,
  subscriptions: FakeSubscriptionState,
): FakeDevicesState {
  const states = new Map<string, FakeDeviceState>();

  const state: FakeDevicesState = {
    of(accountIdHex) {
      const known = states.get(accountIdHex) ?? {
        snapshot: { newDevice: null, prompts: [], moves: [], deviceGroupStalled: false, chatProgress: [] },
        linkedDevices: [],
        signIns: [],
        compromise: [],
        historyImports: [],
        keyPackageRefreshOverdue: false,
        chatsClosed: 0,
        leftoverChats: 0,
        startedFresh: false,
        signInsChecked: true,
      };
      states.set(accountIdHex, known);
      return known;
    },
    setDevices(accountIdHex, change) {
      states.set(accountIdHex, { ...state.of(accountIdHex), ...change });
      for (const key of Object.keys(change) as (keyof FakeDeviceState)[]) {
        const part = parts[key];
        if (part) emit("devicesChanged", { accountIdHex, part });
      }
    },
    hearUnlink(accountIdHex) {
      accounts.unlinkAccount(accountIdHex);
      // As `leave_unlinked` in src-tauri/src/accounts/mod.rs.
      if (subscriptions.active()?.accountIdHex === accountIdHex) accounts.finish();
      else accounts.announce();
      emit("deviceUnlinked", { accountIdHex });
    },
  };
  return state;
}
