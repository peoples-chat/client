// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. The fake of src-tauri/src/commands/linking.rs (flow A of
// docs/device-linking-protocol.md). There is no other device: on the new device, the fake's "other device" scans the code
// after `fakeLinkTiming.scanAfter` and approves after `approveAfter`; on the old device, any code of a new device is
// answered at once by "Anna's phone". The emoji are always compared by the devices, so it ends linked.
import type { CodeLinkEndReason, CodeLinkState } from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";
import { scopedCommands } from "../scoped";

/** RFC 4648 base32 of 49 bytes without padding, as a real code without relay hints. */
const codeLength = 79;

/** A new device's code (flag 0), as the fake shows it. Not a real code: nothing can be derived from it. */
export const fakeTargetCode = `PCL1:AA${"FAKECODE".repeat(10)}`.slice(0, 5 + codeLength);
/** An old device's code (flag 1, flow B): the old device refuses it as one of its own role. */
export const fakeSourceCode = `PCL1:AE${"FAKECODE".repeat(10)}`.slice(0, 5 + codeLength);
/** The account the fake's other device sends. */
export const fakeLinkedAccount = { accountIdHex: "a".repeat(64), displayName: "Anna", npub: `npub1${"q".repeat(58)}` };
/** How long the fake's other device takes, in milliseconds. Tests may change them. */
export const fakeLinkTiming = { scanAfter: 3000, approveAfter: 2000 };

/** What the old device makes of a scanned text, as `QrCode::parse_for(Source, …)`. */
function scanned(text: string): CodeLinkEndReason | "target" {
  const code = text.trim();
  if (!code.startsWith("PCL1:")) return "notACode";
  const body = code.slice(5);
  if (!/^[A-Z2-7]+$/.test(body) || body.length < codeLength) return "damagedCode";
  // The flag byte is the first eight bits: the first letter and the top three bits of the second.
  if (body[0] !== "A") return "damagedCode";
  const second = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(body[1] ?? "");
  if (second >> 2 === 1) return "sameRole";
  return second >> 2 === 0 ? "target" : "damagedCode";
}

export const linking = ((context: FakeContext) => {
  const { inScope } = scopedCommands(context);
  let state: CodeLinkState = { type: "idle" };
  let timers: ReturnType<typeof setTimeout>[] = [];
  const set = (next: CodeLinkState) => {
    state = next;
    context.emit("codeLinkChanged", { state: next });
  };
  const stop = () => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
  };
  const later = (milliseconds: number, then: () => void) => {
    timers.push(setTimeout(then, milliseconds));
  };
  const ended = (reason: CodeLinkEndReason): CodeLinkState => ({ type: "ended", reason });

  return {
    codeLinkState: async () => state,
    showLinkCode: async (_deviceName: string, _platform: string) => {
      stop();
      set({ type: "showingCode", code: fakeTargetCode, expiresAt: Math.floor(Date.now() / 1000) + 120 });
      later(fakeLinkTiming.scanAfter, () => {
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
    scanLinkCode: async (scopeId: string, text: string) =>
      inScope(scopeId, true, (accountIdHex) => {
        const read = scanned(text);
        if (read !== "target") return ok(ended(read));
        stop();
        set({ type: "approve", deviceName: "Anna's phone", platform: "iOS", accountIdHex });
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
      set({ type: "linking", accountIdHex });
      later(500, () => set({ type: "linked", accountIdHex }));
      return true;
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
