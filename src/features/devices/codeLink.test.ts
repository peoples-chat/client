// SPDX-License-Identifier: AGPL-3.0-only
// What the screens of a link by code make of the back end's states (docs/device-linking-protocol.md, sections 7 and 9).
import { describe, expect, it } from "vitest";
import type { CodeLinkState } from "../../backend/backend";
import { fakeSourceCode, fakeTargetCode } from "../../backend/fake/areas/linking";
import { da } from "../../i18n/locales/da";
import { translator } from "../../i18n/translate";
import { endingOf, endReasons, linkRuns, looksLikeLinkCode, platformName } from "./codeLink";

const t = translator("en");

describe("what the camera passes on", () => {
  it("is a linking code of either role, with white space around it", () => {
    expect(looksLikeLinkCode(fakeTargetCode)).toBe(true);
    expect(looksLikeLinkCode(` ${fakeSourceCode}\n`)).toBe(true);
  });

  it("is not a profile link, a key or anything else", () => {
    for (const text of ["", "nostr:npub1abc", "ncryptsec1qqq", "nsec1qqq", "https://peoples.chat/link", "pcl1:ABC"]) {
      expect(looksLikeLinkCode(text)).toBe(false);
    }
  });
});

describe("a link that runs", () => {
  it("is cancelled by leaving the screen until the key moved", () => {
    const runs: CodeLinkState[] = [
      { type: "showingCode", code: fakeTargetCode, expiresAt: 0 },
      { type: "waitingForApproval" },
      { type: "connecting" },
      { type: "checkEmoji", emoji: [] },
      { type: "pickRow", deviceName: "", platform: "", accountIdHex: "", rows: [], join: false },
      { type: "approve", deviceName: "", platform: "", accountIdHex: "", join: false },
      { type: "confirmSignIn", accountIdHex: "", npub: "", displayName: "", picture: "" },
      { type: "sending" },
      { type: "signingIn" },
    ];
    for (const state of runs) expect(linkRuns(state)).toBe(true);
    const over: CodeLinkState[] = [
      { type: "idle" },
      { type: "linking", accountIdHex: "" },
      { type: "compareCodes", accountIdHex: "" },
      { type: "linked", accountIdHex: "" },
      { type: "ended", reason: "failed" },
    ];
    for (const state of over) expect(linkRuns(state)).toBe(false);
  });
});

describe("how a link ended", () => {
  it("has words for every reason on both devices", () => {
    for (const reason of endReasons) {
      for (const side of ["old", "new"] as const) {
        const { title, text } = endingOf(reason, side);
        expect(t(title)).not.toBe(title);
        expect(t(text)).not.toBe(text);
      }
    }
  });

  it("says section 9's words for a timeout and a failure: nothing was shared, try again", () => {
    for (const side of ["old", "new"] as const) {
      expect(endingOf("timedOut", side)).toEqual({ title: "devices.code-too-long", text: "devices.code-nothing-shared", retry: true });
      expect(t(endingOf("timedOut", side).title)).toBe("That took too long.");
      expect(t(endingOf("failed", side).title)).toBe("Something got in the way.");
      expect(t(endingOf("failed", side).text)).toBe("Nothing was shared.");
    }
  });

  it("tells the old device to cancel on the new one after a wrong row, and why two answers stopped it", () => {
    expect(t(endingOf("notMatched", "old").text)).toBe(
      "You didn’t tap the row your new device shows, so nothing was shared. Tap Cancel on your new device too.",
    );
    expect(t(endingOf("twoAnswers", "old").text)).toBe(
      "Two devices scanned this code. Make sure nobody else can see your screen, then try again.",
    );
  });

  it("tells no network apart from relays that would not carry the link (#463)", () => {
    for (const side of ["old", "new"] as const) {
      expect(t(endingOf("unreachable", side).title)).toBe("Couldn’t reach the network.");
      expect(t(endingOf("relaysRefused", side).title)).toBe("The link couldn’t get through.");
      expect(t(endingOf("relaysRefused", side).text)).toContain("Nothing was shared.");
      expect(endingOf("relaysRefused", side).retry).toBe(true);
    }
    const danish = translator("da", da);
    expect(danish(endingOf("relaysRefused", "old").title)).toBe("Forbindelsen kom ikke igennem.");
    expect(danish(endingOf("relaysRefused", "old").text)).toContain("Intet blev delt.");
  });

  it("tells the ends of a join (spike #474): another profile, another device answered, an older version, no check", () => {
    for (const side of ["old", "new"] as const) {
      expect(t(endingOf("otherProfile", side).text)).toBe(
        "The two devices are signed in to different profiles, so nothing was shared.",
      );
      expect(t(endingOf("answeredElsewhere", side).text)).toBe("Another of your devices answered this request.");
      expect(t(endingOf("notVerified", side).text)).toContain("someone else may have your profile key");
      expect(endingOf("answeredElsewhere", side).retry).toBe(true);
    }
    expect(t(endingOf("otherDeviceOutdated", "new").text)).toBe(
      "Your other device has an older version of peoples.chat. Update it and try again.",
    );
    expect(endingOf("otherDeviceOutdated", "new").retry).toBe(false);
    const danish = translator("da", da);
    expect(danish(endingOf("otherDeviceOutdated", "new").text)).toBe(
      "Din anden enhed har en ældre version af peoples.chat. Opdater den, og prøv igen.",
    );
  });

  it("names the screen to open when a code of the device's own role was scanned", () => {
    expect(t(endingOf("sameRole", "new").title)).toBe("That code is from another new device.");
    expect(t(endingOf("sameRole", "new").text)).toBe(
      "Open Settings → Linked devices → Link a new device on the device you already use.",
    );
  });

  it("offers no new attempt where one cannot help", () => {
    for (const reason of ["rateLimited", "remoteSigner", "linkFailed", "setupNeeded"] as const) {
      expect(endingOf(reason, "old").retry).toBe(false);
    }
  });
});

describe("the system's name", () => {
  it("is the phone's, or the computer's, or none", () => {
    expect(platformName("ios", null)).toBe("iOS");
    expect(platformName("android", null)).toBe("Android");
    expect(platformName(null, "macos")).toBe("macOS");
    expect(platformName(null, "windows")).toBe("Windows");
    expect(platformName(null, "linux")).toBe("Linux");
    expect(platformName(null, null)).toBe("");
  });
});
