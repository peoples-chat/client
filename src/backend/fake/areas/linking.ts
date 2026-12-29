// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. The fake of core/crates/domain/src/api/linking.rs (flows A and B
// of docs/device-linking-protocol.md). There is no other device: on the new device, the fake's "other device" scans the
// code after `fakeLinkTiming.scanNewDeviceAfter` (never, at first) and approves after `approveAfter`; on the old device, any code of a new device is
// answered at once by "Anna's phone". In flow B the old device's code is scanned after `scanAfter` by "Anna's laptop",
// whose emoji are `fakeCheckEmoji` in row `fakeRightRow`; on the new device, an old device's code shows those emoji and
// the key arrives after `approveAfter`. MDK's emoji are always compared by the devices, so it ends linked. A yes to "Sign in
// as …?" signs the new device in to the account the other device sent. A join (spike #474) goes the same way without a key,
// and leaves the account with a device group of this device and "Anna's phone".
import type { CodeLinkEmoji, CodeLinkEndReason, CodeLinkState } from "../../backend";
import { fakeAccount } from "../accounts";
import { type FakeArea, type FakeContext, ok } from "../context";
import { fakeLinkedDevice } from "../devices";
import { scopedCommands } from "../scoped";

/**
 * RFC 4648 base32 of 86 bytes without padding, as a real code of the released app: 49 bytes and its two rendezvous
 * relays as hints, wss://nos.lol and wss://relay.primal.net (#463). A code without hints has 79; the fake takes both.
 */
const codeLength = 138;
const shortestCode = 79;

/** A new device's code (flag 0), as the fake shows it. Not a real code: nothing can be derived from it. */
export const fakeTargetCode = `PCL1:AA${"FAKECODE".repeat(18)}`.slice(0, 5 + codeLength);
/** An old device's code (flag 1, flow B): the old device refuses it as one of its own role. */
export const fakeSourceCode = `PCL1:AE${"FAKECODE".repeat(18)}`.slice(0, 5 + codeLength);
/** The account the fake's other device sends. */
export const fakeLinkedAccount = { accountIdHex: "a".repeat(64), displayName: "Anna", npub: `npub1${"q".repeat(58)}` };
/**
 * How long the fake's other device takes, in milliseconds. Tests may change them. A new device's own code (flow A) is
 * scanned after `scanNewDeviceAfter`, and never while that is `null`: a computer shows its code on the first screen (#413),
 * where nobody is about to scan it.
 */
export const fakeLinkTiming = {
  scanAfter: 3000,
  approveAfter: 2000,
  scanNewDeviceAfter: null as number | null,
  /** How long the relays of a session take to connect before a code can be shown (#465): none, at first. */
  connectAfter: 0,
};

/** Flow B: the three emoji the fake's new device shows (Matrix's numbers 0, 1 and 2), and the decoys around them. */
export const fakeCheckEmoji: CodeLinkEmoji[] = [
  { emoji: "🐶", description: "Dog" },
  { emoji: "🐱", description: "Cat" },
  { emoji: "🦁", description: "Lion" },
];
const fakeDecoys: CodeLinkEmoji[][] = [
  [
    { emoji: "🐎", description: "Horse" },
    { emoji: "🦄", description: "Unicorn" },
    { emoji: "🐷", description: "Pig" },
  ],
  [
    { emoji: "🐘", description: "Elephant" },
    { emoji: "🐰", description: "Rabbit" },
    { emoji: "🐼", description: "Panda" },
  ],
];
/** Where the fake puts the right row among its three. */
export const fakeRightRow = 1;

/** Which role's code a scanned text is, as `QrCode::parse`, or why it is none. */
function scanned(text: string): CodeLinkEndReason | "target" | "source" {
  const code = text.trim();
  if (!code.startsWith("PCL1:")) return "notACode";
  const body = code.slice(5);
  if (!/^[A-Z2-7]+$/.test(body) || body.length < shortestCode) return "damagedCode";
  // The flag byte is the first eight bits: the first letter and the top three bits of the second.
  if (body[0] !== "A") return "damagedCode";
  const second = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(body[1] ?? "");
  if (second >> 2 === 1) return "source";
  return second >> 2 === 0 ? "target" : "damagedCode";
}

export const linking = ((context: FakeContext) => {
  const { inScope } = scopedCommands(context);
  /** The key arrived and was installed: the new device is signed in to the account the other device sent. */
  const install = (accountIdHex: string) => {
    const known = context.accounts.find(accountIdHex);
    if (known) context.accounts.change(accountIdHex, { signedOut: false });
    else context.accounts.add({ ...fakeAccount(accountIdHex, fakeLinkedAccount.npub, fakeLinkedAccount.displayName), running: false });
    context.accounts.announce();
  };
  let state: CodeLinkState = { type: "idle" };
  let timers: ReturnType<typeof setTimeout>[] = [];
  const set = (next: CodeLinkState) => {
    state = next;
    context.emit("codeLinkChanged", { state: next });
  };
  /** Counts the links started or stopped: a code whose relays connected after another start is not shown. */
  let generation = 0;
  const stop = () => {
    generation += 1;
    for (const timer of timers) clearTimeout(timer);
    timers = [];
  };
  /**
   * The relays of a new session connect, then `show` shows its code; the state as it is when something else started or
   * ended the link meanwhile. At once without a delay, as before #465.
   */
  const afterConnect = async <T,>(show: () => T, meanwhile: () => T): Promise<T> => {
    if (fakeLinkTiming.connectAfter <= 0) return show();
    const mine = generation;
    await new Promise((resolve) => setTimeout(resolve, fakeLinkTiming.connectAfter));
    return generation === mine ? show() : meanwhile();
  };
  const later = (milliseconds: number, then: () => void) => {
    timers.push(setTimeout(then, milliseconds));
  };
  const ended = (reason: CodeLinkEndReason): CodeLinkState => ({ type: "ended", reason });
  /**
   * A join went through: MDK's pairing links, and the account's device group has this device and the fake's other one,
   * "Anna's phone", unless the account already had one.
   */
  const joined = (accountIdHex: string, deviceName: string, platform: string) => {
    set({ type: "linking", accountIdHex });
    later(500, () => {
      if (context.devices.of(accountIdHex).linkedDevices.length === 0) {
        const now = Math.floor(Date.now() / 1000);
        context.devices.setDevices(accountIdHex, {
          linkedDevices: [
            fakeLinkedDevice("e".repeat(64), { isThisDevice: true, label: deviceName, platform, linkedAt: now }),
            fakeLinkedDevice("f".repeat(64), { label: "Anna's phone", platform: "iOS", linkedAt: now, lastActiveAt: now }),
          ],
        });
      }
      set({ type: "linked", accountIdHex });
    });
  };

  return {
    codeLinkState: async () => state,
    showLinkCode: async (_deviceName: string, _platform: string) => {
      stop();
      return afterConnect(
        () => {
          set({ type: "showingCode", code: fakeTargetCode, expiresAt: Math.floor(Date.now() / 1000) + 120 });
          const scanAfter = fakeLinkTiming.scanNewDeviceAfter;
          if (scanAfter === null) return ok(state);
          later(scanAfter, () => {
            set({ type: "waitingForApproval" });
            later(fakeLinkTiming.approveAfter, () =>
              set({
                type: "confirmSignIn",
                accountIdHex: fakeLinkedAccount.accountIdHex,
                npub: fakeLinkedAccount.npub,
                displayName: fakeLinkedAccount.displayName,
                picture: "",
              }),
            );
          });
          return ok(state);
        },
        () => ok(state),
      );
    },
    scanLinkCode: async (scopeId: string, text: string) =>
      inScope(scopeId, true, (accountIdHex) => {
        const read = scanned(text);
        if (read === "source") return ok(ended("sameRole"));
        if (read !== "target") return ok(ended(read));
        stop();
        set({ type: "approve", deviceName: "Anna's phone", platform: "iOS", accountIdHex, join: false });
        return ok(state);
      }),
    approveCodeLink: async (_reason: string) => {
      if (state.type !== "approve") return ok(false);
      const { accountIdHex } = state;
      set({ type: "sending" });
      set({ type: "linking", accountIdHex });
      later(500, () => set({ type: "linked", accountIdHex }));
      return ok(true);
    },
    answerLinkSignIn: async (accept: boolean) => {
      if (state.type !== "confirmSignIn") return false;
      const { accountIdHex } = state;
      if (!accept) {
        set(ended("declined"));
        return true;
      }
      set({ type: "signingIn" });
      install(accountIdHex);
      set({ type: "linking", accountIdHex });
      later(500, () => set({ type: "linked", accountIdHex }));
      return true;
    },
    showSourceLinkCode: async (scopeId: string) => {
      const refused = inScope(scopeId, true, () => ok(null));
      if (refused.status === "error") return refused;
      stop();
      return afterConnect(
        () =>
          inScope(scopeId, true, (accountIdHex) => {
            set({ type: "showingCode", code: fakeSourceCode, expiresAt: Math.floor(Date.now() / 1000) + 120 });
            later(fakeLinkTiming.scanAfter, () => {
              set({ type: "connecting" });
              const rows = [...fakeDecoys];
              rows.splice(fakeRightRow, 0, fakeCheckEmoji);
              set({ type: "pickRow", deviceName: "Anna's laptop", platform: "macOS", accountIdHex, rows, join: false });
            });
            return ok(state);
          }),
        () => ok(state),
      );
    },
    scanSourceLinkCode: async (text: string, _deviceName: string, _platform: string) => {
      const read = scanned(text);
      if (read === "target") return ended("sameRole");
      if (read !== "source") return ended(read);
      stop();
      set({ type: "connecting" });
      set({ type: "checkEmoji", emoji: fakeCheckEmoji });
      later(fakeLinkTiming.approveAfter, () =>
        set({
          type: "confirmSignIn",
          accountIdHex: fakeLinkedAccount.accountIdHex,
          npub: fakeLinkedAccount.npub,
          displayName: fakeLinkedAccount.displayName,
          picture: "",
        }),
      );
      return state;
    },
    // A join (spike #474): the new device signed in with the key; the old device approves, no key comes, and it is linked.
    showJoinCode: async (scopeId: string, deviceName: string, platform: string) =>
      inScope(scopeId, true, (accountIdHex) => {
        stop();
        set({ type: "showingCode", code: fakeTargetCode, expiresAt: Math.floor(Date.now() / 1000) + 120 });
        const scanAfter = fakeLinkTiming.scanNewDeviceAfter;
        if (scanAfter !== null) {
          later(scanAfter, () => {
            set({ type: "waitingForApproval" });
            later(fakeLinkTiming.approveAfter, () => joined(accountIdHex, deviceName, platform));
          });
        }
        return ok(state);
      }),
    scanJoinCode: async (scopeId: string, text: string, deviceName: string, platform: string) =>
      inScope(scopeId, true, (accountIdHex) => {
        const read = scanned(text);
        if (read === "target") return ok(ended("sameRole"));
        if (read !== "source") return ok(ended(read));
        stop();
        set({ type: "connecting" });
        set({ type: "checkEmoji", emoji: fakeCheckEmoji });
        later(fakeLinkTiming.approveAfter, () => joined(accountIdHex, deviceName, platform));
        return ok(state);
      }),
    pickLinkRow: async (row: number | null, _reason: string) => {
      if (state.type !== "pickRow") return ok(false);
      if (row !== fakeRightRow) {
        set(ended("notMatched"));
        return ok(false);
      }
      // The right row: the fake's owner is always proven.
      const { accountIdHex } = state;
      set({ type: "sending" });
      set({ type: "linking", accountIdHex });
      later(500, () => set({ type: "linked", accountIdHex }));
      return ok(true);
    },
    cancelCodeLink: async () => {
      const running = !["idle", "ended", "linked"].includes(state.type);
      if (!running) return false;
      stop();
      set(ended("cancelled"));
      return true;
    },
  };
}) satisfies FakeArea;
