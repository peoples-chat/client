// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. What the screens of a link by code (flows A and B of
// docs/device-linking-protocol.md) make of the back end's states: which end says what (sections 7 and 9), what a camera
// may pass on (6.6), and what this device calls itself.
import type { CodeLinkEndReason, CodeLinkState, DesktopSystem, PhoneSystem } from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";

/** The old device holds the profile and sends it; the new one receives it. */
export type CodeLinkSide = "old" | "new";

/** What a code of either flow begins with (6.1). */
const codePrefix = "PCL1:";

/**
 * Whether the camera may hand a text to the back end. A text that is not a linking code is told on the camera, as other
 * scanners do; the back end checks the rest (role, damage) and says why it refused.
 */
export const looksLikeLinkCode = (text: string): boolean => text.trim().startsWith(codePrefix);

/**
 * The states in which a handover runs here, and leaving the screen cancels it. Once the key moved (`linking`), MDK's
 * pairing goes on without the screen, as any link does. Nobody is asked to compare MDK's emoji (Brian, 2026-12-10,
 * #473): where the devices cannot, the link ends (spike #474, card 2).
 */
export function linkRuns(state: CodeLinkState): boolean {
  return !["idle", "ended", "linked", "linking"].includes(state.type);
}

/**
 * A code that nobody scanned stops renewing after this long, and the screen offers a new one (#413): showing a code keeps
 * a session open on a relay, and a new one every two minutes (6.8, 6.11).
 */
export const codeShownFor = 10 * 60 * 1000;

/** The name this device gives itself until the user gives it one: what it is. */
export function defaultDeviceName(system: PhoneSystem | null, t: Translate): string {
  if (system === "ios") return t("devices.kind-iphone");
  if (system === "android") return t("devices.kind-android");
  return t("devices.kind-computer");
}

/** The system's name that the other device is shown (S1), only a claim. */
export function platformName(phone: PhoneSystem | null, desktop: DesktopSystem | null): string {
  if (phone === "ios") return "iOS";
  if (phone === "android") return "Android";
  if (desktop === "macos") return "macOS";
  if (desktop === "windows") return "Windows";
  if (desktop === "linux") return "Linux";
  return "";
}

/** How an ended link is told: a title, a line under it, and whether the user can try again from here. */
export interface Ending {
  title: MessageKey;
  text: MessageKey;
  retry: boolean;
}

const nothingShared: MessageKey = "devices.code-nothing-shared";

/**
 * The words of section 9 where it has them, and of section 7 for the cases it lists. `setupNeeded` and `noAnswer` are not
 * told here: the new device goes on to the setup, and a scan without an answer opens the camera again (section 7).
 */
export function endingOf(reason: CodeLinkEndReason, side: CodeLinkSide): Ending {
  switch (reason) {
    case "timedOut":
      return { title: "devices.code-too-long", text: nothingShared, retry: true };
    case "notMatched":
      return side === "old"
        ? { title: "devices.code-stopped", text: "devices.code-not-matched-old", retry: true }
        : { title: "devices.code-stopped", text: "devices.code-not-matched-new", retry: true };
    case "twoAnswers":
      return side === "old"
        ? { title: "devices.code-stopped", text: "devices.code-two-answers-old", retry: true }
        : { title: "devices.code-stopped", text: "devices.code-two-answers-new", retry: true };
    case "sameRole":
      return side === "old"
        ? { title: "devices.code-same-role-old", text: "devices.code-same-role-old-text", retry: true }
        : { title: "devices.code-same-role-new", text: "devices.code-same-role-new-text", retry: true };
    case "notACode":
      return { title: "devices.code-not-a-code", text: "devices.code-not-a-code-text", retry: true };
    case "damagedCode":
      return { title: "devices.code-damaged", text: "devices.code-damaged-text", retry: true };
    case "cancelled":
      return { title: "devices.code-stopped", text: nothingShared, retry: true };
    case "cancelledElsewhere":
      return { title: "devices.code-stopped", text: "devices.code-cancelled-elsewhere", retry: true };
    case "declined":
      return { title: "devices.code-stopped", text: "devices.code-declined", retry: true };
    case "rateLimited":
      return { title: "devices.code-rate-limited", text: "devices.code-rate-limited-text", retry: false };
    case "remoteSigner":
      return { title: "devices.code-remote-signer", text: "devices.code-remote-signer-text", retry: false };
    case "unreachable":
      return { title: "devices.code-unreachable", text: nothingShared, retry: true };
    case "relaysRefused":
      return { title: "devices.code-refused", text: "devices.code-refused-text", retry: true };
    case "replaced":
      return { title: "devices.code-stopped", text: "devices.code-replaced", retry: true };
    case "linkFailed":
      return side === "old"
        ? { title: "devices.code-link-failed-old", text: "devices.code-link-failed-old-text", retry: false }
        : { title: "devices.code-link-failed-new", text: "devices.code-link-failed-new-text", retry: false };
    case "setupNeeded":
      return { title: "devices.code-setup-needed", text: "devices.code-setup-needed-text", retry: false };
    case "noAnswer":
      return { title: "devices.code-no-answer", text: "devices.code-no-answer-text", retry: true };
    case "failed":
      return { title: "devices.code-failed", text: nothingShared, retry: true };
    // A join (spike #474): the new device already had the key. The screens that start one are #474's card 3.
    case "otherProfile":
      return { title: "devices.code-stopped", text: "devices.code-other-profile", retry: false };
    case "answeredElsewhere":
      return { title: "devices.code-stopped", text: "devices.end-answered-elsewhere", retry: true };
    case "otherDeviceOutdated":
      return { title: "devices.code-stopped", text: "devices.code-update-other-device", retry: false };
    case "notVerified":
      return { title: "devices.code-stopped", text: "devices.end-verification-failed", retry: true };
  }
}

/** Every reason, for tests that go through all of them. */
export const endReasons: readonly CodeLinkEndReason[] = [
  "cancelled",
  "cancelledElsewhere",
  "declined",
  "timedOut",
  "noAnswer",
  "twoAnswers",
  "notMatched",
  "notACode",
  "damagedCode",
  "sameRole",
  "rateLimited",
  "remoteSigner",
  "unreachable",
  "relaysRefused",
  "replaced",
  "linkFailed",
  "setupNeeded",
  "failed",
  "otherProfile",
  "answeredElsewhere",
  "otherDeviceOutdated",
  "notVerified",
];
