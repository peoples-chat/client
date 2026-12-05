// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/UserFacingErrorTests.swift and
// whitenoise-mac/whitenoise-macTests/UserFacingErrorTests.swift.
import { describe, expect, it } from "vitest";
import { type CommandError, type ErrorCode, errorCodes } from "../backend/backend";
import { BackendError } from "../backend/call";
import { presentError, userFacingError } from ".";

const hex = "ab".repeat(32);
const detail = `nsec1qqqqqqqq relay wss://example failed for ${hex}`;

/** An error with every field the codes have, all private. */
const loaded = (code: ErrorCode) =>
  ({
    code,
    details: detail,
    account: hex,
    accountRef: hex,
    groupIdHex: hex,
    memberIdHex: hex,
    memberIdsHex: [hex],
    currentEventIdHex: hex,
    reason: code === "Nip46" ? "rejected" : "notFound",
    artifact: "commit",
    kind: "malformedField",
  }) as unknown as CommandError;

describe("every code", () => {
  it.each(errorCodes)("%s has a sentence without the error's data", (code) => {
    const message = userFacingError(loaded(code));
    expect(message).toMatch(/^[A-Zp]/);
    expect(message).not.toMatch(/nsec1|wss:|abab|undefined|errors\./);
    expect(message).not.toContain(code);
  });
});

describe("iOS's own texts", () => {
  const cases: [CommandError, string][] = [
    [
      { code: "FollowListUnavailable" },
      "Your follow list is unavailable from relays. Check your connection and relay settings, then try again. No follows were changed.",
    ],
    [{ code: "FollowListTooLarge" }, "Your follow list is too large to change here. No follows were changed."],
    [{ code: "MediaAttachmentRejected", kind: "unsupportedFormat", details: detail }, "Unsupported attachment"],
    [{ code: "MediaAttachmentRejected", kind: "missingField", details: detail }, "Attachment couldn’t be read"],
    [{ code: "MediaUnfetchable", details: detail }, "No safe download location is available for this attachment."],
    [{ code: "MediaDownloadFailed", details: detail }, "Attachment download failed. Please try again."],
    [
      { code: "MissingKeyPackage", account: hex, reason: "obsoleteOnly" },
      "This person's app is out of date. Ask them to update it and open it, then try again.",
    ],
    [
      { code: "MissingKeyPackage", account: hex, reason: "notFound" },
      // 5.2.8, in place of the key package and inbox relay errors.
      "This person can't get messages in peoples.chat yet. Ask them to open the app, or invite them.",
    ],
    [
      { code: "DirectoryLookupIncomplete", account: hex },
      "Couldn't finish looking this person up. Check your connection and try again.",
    ],
    [
      { code: "GroupCatchingUp", groupIdHex: hex },
      "This chat may be out of date on this device. Wait for it to sync, then try again.",
    ],
    [
      { code: "GroupCommitUndelivered", groupIdHex: hex },
      "The group's last change hasn't reached all of its relays yet. Try again in a moment.",
    ],
    [{ code: "InvalidEditTarget" }, "This message can't be edited."],
    [
      { code: "StorageFull", details: detail },
      "This device is out of storage. Free up some space and try again.",
    ],
    [{ code: "DuplicateIdentity", account: hex }, "Identity already signed in on this device"],
    [{ code: "AccountSetupRecoveryRequired" }, "Incomplete identity setup needs approval to recover."],
    [{ code: "AccountSetupRetryRequired" }, "Identity setup can be resumed. Try importing again."],
    [{ code: "AccountSetupKeyPackageRecoveryAvailable" }, "Identity setup can be resumed. Try importing again."],
    [
      { code: "GroupSendQueueFull", groupIdHex: hex },
      "This chat is still catching up. Wait for it to finish, then resend your message.",
    ],
    [
      { code: "GroupUnrecoverableRepairRequired", groupIdHex: hex },
      "This conversation needs to be rejoined before you can send messages.",
    ],
    [{ code: "AccountWorkerBusy" }, "This account is still catching up. Try again in a moment."],
    [
      { code: "AccountWorkerResponseTimedOut" },
      "The operation may have completed. Refreshing the conversation is required before retrying.",
    ],
    [
      { code: "AccountUnlinked", accountRef: hex },
      "Another of your devices unlinked this one. Sign out of this profile here, then sign in again to link this device anew.",
    ],
  ];

  it.each(cases)("%j", (error, expected) => {
    expect(userFacingError(error)).toBe(expected);
    // The screen's fallback does not replace them, and throwing changes nothing.
    expect(userFacingError(error, "Please try again.")).toBe(expected);
    expect(userFacingError(new BackendError(error))).toBe(expected);
  });

  it("differ for each refusal of 0.15", () => {
    const codes: ErrorCode[] = [
      "EventTooLarge",
      "MediaReferenceStaleEpoch",
      "MediaReferenceEpochUnsettled",
      "GroupRecoveryUnsettled",
      "GroupRecoverySourceMismatch",
      "AccountUnlinked",
      "InvalidEmojiSet",
      "EmojiSetNotFound",
      "EmojiSetNetwork",
      "EmojiSetChanged",
      "EmojiSetLimit",
      "EmojiImageTooLarge",
      "EmojiImageUnsupported",
      "EmojiSetInstallCancelled",
    ];
    expect(new Set(codes.map((code) => userFacingError(loaded(code)))).size).toBe(codes.length);
  });

  it("name what the relays refused as too large", () => {
    const artifacts = ["applicationMessage", "welcome", "commit", "other"] as const;
    const messages = artifacts.map((artifact) =>
      userFacingError({ code: "EventTooLarge", artifact, sizeClass: "from1To2Mib" }),
    );
    expect(new Set(messages).size).toBe(artifacts.length);
  });
});

describe("a refusal of the device group", () => {
  const refusal = (reason: string) => ({ code: "Runtime", details: `runtime: device group refused: ${reason}` }) as const;

  it.each([
    ["pairing_unsupported", "Linking devices isn’t turned on in this build."],
    ["roster_unsupported", "Linking devices isn’t turned on in this build."],
    ["too_many_devices", "Your profile already has 20 devices. Remove one before linking another."],
    ["label_too_long (64)", "Enter a shorter device name."],
    ["sign_in_answered", "That sign-in was already answered."],
    ["sign_in_answered_elsewhere", "That sign-in was answered on another device."],
    ["something_new", "Something went wrong with your linked devices. Try again."],
    ["constructor", "Something went wrong with your linked devices. Try again."],
  ])("%s", (reason, expected) => {
    expect(userFacingError(refusal(reason), "Not this")).toBe(expected);
  });

  it("without a reason is any other error", () => {
    expect(userFacingError(refusal(""))).toBe("Something went wrong. Please try again.");
  });
});

describe("a signer's failure", () => {
  it.each([
    ["rejected", "Your signer declined the request."],
    ["cancelled", "Your signer declined the request."],
    ["mismatch", "Your signer is signed in to a different account."],
    ["loggedOut", "Your signer signed this account out. Connect it again to continue."],
    ["permissionApprovalRequired", "Review and approve your signer's permissions, then try again."],
    ["timeout", "Your signer is unavailable."],
    ["storage", "Something went wrong with your signer. Please try again."],
  ] as const)("%s", (reason, expected) => {
    expect(userFacingError({ code: "Nip46", reason })).toBe(expected);
  });
});

describe("the screen's fallback", () => {
  it("is shown for an error iOS does not explain, and for anything else thrown", () => {
    expect(userFacingError({ code: "Runtime", details: "Relay unavailable" }, "Try importing again.")).toBe(
      "Try importing again.",
    );
    expect(userFacingError({ code: "UnknownGroup", groupIdHex: hex }, "Try again")).toBe("Try again");
    expect(userFacingError(new Error(detail), "Try again")).toBe("Try again");
  });

  it.each([
    ["network timed out", "Network timed out"],
    ["  recipient KeyPackage incompatible", "Recipient KeyPackage incompatible"],
    ["“relay” returned HTTP 503", "“Relay” returned HTTP 503"],
    ["échec du relais", "Échec du relais"],
    ["HTTP 503", "HTTP 503"],
    ["503", "503"],
    [" \n", "Please try again."],
    [`rejected NSEC1${"q".repeat(58)}`, "Rejected nsec1…"],
    [`Could not use "key".\nRejected ${hex}`, 'Could not use "key".\nRejected …'],
  ])("%j reads %j", (fallback, expected) => {
    expect(userFacingError({ code: "Runtime", details: "" }, fallback)).toBe(expected);
  });

  it("is not a wall of text", () => {
    expect(userFacingError(undefined, "x".repeat(5000)).length).toBe(4000);
  });
});

describe("the runtime owner's error", () => {
  it("has its own text, or the fallback", () => {
    const full = { code: "storageFull" } as const;
    expect(userFacingError(new BackendError(full), "Try again")).toBe(
      "This device is out of storage. Free up some space and try again.",
    );
    expect(userFacingError({ code: "io" }, "Try again")).toBe("Try again");
    expect(userFacingError({ code: "io" })).toBe("Please try again.");
    expect(presentError("Open", full).diagnostic).toBe("storageFull");
  });
});

describe("what is not a command's error", () => {
  it.each([new Error(detail), detail, undefined, null, { code: "Nonsense", details: detail }])(
    "reads as a general failure: %j",
    (error) => {
      expect(userFacingError(error)).toBe("Something went wrong. Please try again.");
    },
  );
});

describe("a failure to present", () => {
  it("has its title, its text, and the code as the only diagnostic", () => {
    expect(presentError("import failed", new BackendError({ code: "Io", details: detail }))).toEqual({
      title: "Import failed",
      message: "Couldn’t read or write a file on this device. Please try again.",
      diagnostic: "Io",
    });
    expect(presentError("Send failed", new Error(detail))).toEqual({
      title: "Send failed",
      message: "Something went wrong. Please try again.",
    });
  });
});
