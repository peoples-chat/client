// SPDX-License-Identifier: AGPL-3.0-only
// The typed errors, over both implementations of the back end, and a consumer in the app for every command and event.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { sep } from "node:path";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import { type Backend, type CommandError, type ErrorCode, errorCodes } from "./backend";
import { commands, events } from "./bindings";
import { createFakeBackend, fail, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [known] = fakePeople;
if (!known) throw new Error("the fake knows nobody");

afterEach(() => clearMocks());

/**
 * What the back end offers and no screen uses yet, by reason (review F13). Each reason names the task (a GitHub issue,
 * `#<n>`), the item in `docs/ui-decisions.md` or the document that says why. Take a name out when something starts to use it.
 */
const unconsumedAllowlist: { why: string; names: string[] }[] = [
  {
    why: "#756 (core split P4.18d): the core's picker (openPeoplePicker, chats/people/picker.rs) searches and looks up with them",
    names: ["openUserSearch", "resolveRecipient"],
  },
  {
    why: "#756 (core split P4.16b): the core pairs with a remote signer through them (openRemoteSignerFlow, identity/nip46/flow.rs)",
    names: [
      "startRemoteSignerPairing",
      "approveRemoteSignerPairing",
      "remoteSignerPairingOffer",
      "connectRemoteSignerPairing",
      "remoteSignerPairingStatus",
      "completeRemoteSignerPairingApproval",
      "cancelRemoteSignerPairing",
      "signInWithRemoteSigner",
      "pairRemoteSignerAgain",
    ],
  },
  {
    why: "#756 (core split P4.17b): the core reads a chat from its row (markChatRead, api/chats.rs)",
    names: ["markTimelineMessageRead"],
  },
  {
    why: "#756 (core split P4.17a): the core reads the members of rows named Note to self (PresentedChatRow.noteToSelf, chats/list/notes.rs)",
    names: ["groupMemberIdsPage"],
  },
  {
    why: "#756 (core split P4.11g): the core reads who reacted for the reactions sheet (openReactionDetails, conversation/mutations/reactors.rs)",
    names: ["messageReactions"],
  },
  {
    why: "#756 (core split P4.11h): the core reads who voted for the votes sheet (openPollVotes, conversation/polls/votes.rs)",
    names: ["pollVotes"],
  },
  {
    why: "#756 (core split P4.11k): the core sends an answer in a thread and an edit from its text composer (openTextComposer, conversation/composer/text.rs)",
    names: ["editLocalMessageWithClientToken", "editMessage", "sendThreadMessage"],
  },
  {
    why: "#756 (core split P4.11l): the core casts what a press on an option votes for (voteInPoll, api/polls.rs)",
    names: ["castPollVote"],
  },
  {
    why: "#756 (core split P4.12a): the core's composer measures what is added against the limits (media/write/admission.rs)",
    names: ["mediaUploadLimits"],
  },
  {
    why: "#756 (core split P4.12b): the core's composer adds the files and the voice notes to the draft, follows their copies and takes attachments out of it (conversation/composer/attach.rs, voice.rs)",
    names: ["stageDraftAttachment", "draftTransferProgress", "cancelDraftTransfer", "saveMessageDraftInputsIfRevision"],
  },
  {
    why: "#756 (core split P4.12c): the core asks for an attachment and follows its download until it is kept or will not be (acquireAttachment, media/read/acquire.rs)",
    names: ["requestAutomaticAttachment", "requestExplicitAttachment", "downloadAttachmentAgain", "openAttachmentTransfers"],
  },
  {
    why: "#756 (core split P4.12d): the core sends a forward's text and asks what a send that failed did (sendForward, conversation/forward/plan.rs)",
    names: ["sendTextWithClientToken", "localSendStatus"],
  },
  {
    why: "#756 (core split P4.15a): the key form signs in with signIn, which takes these steps and asks the user before it goes on past a refusal; tests begin a setup with the first, and refuse either to bring the questions",
    names: ["beginOnboarding", "loginRecoveringIncompleteSetup"],
  },
  {
    why: "#756 (core split P4.15d): the account setup runs in the core (openAccountSetup, sendAccountSetup, identity/onboarding/setup.rs), which takes these steps; the fake's copy of it sends through them, so that tests hold, refuse and count each",
    names: [
      "onboardingSnapshot",
      "openOnboarding",
      "advanceOnboarding",
      "retryOnboardingStep",
      "continueOnboardingWithout",
      "setOnboardingDiscoveryRelays",
      "searchOnboardingDefaultRelays",
      "proposeOnboardingRelays",
      "proposeOnboardingRelayRepair",
      "useOnboardingRecommendedRelays",
      "saveOnboardingProfile",
      "approveOnboardingRepair",
      "cancelOnboardingRepair",
      "acknowledgeOnboardingSingleDevice",
      "cancelOnboarding",
    ],
  },
  {
    why: "#756 (core split P4.15b): the recovery before the key form resets and removes with recoverProfile and removeBrokenProfile, which take these steps; tests hold and refuse the reset, and count both",
    names: ["onboardingRecoveryRequired", "recoverOnboarding"],
  },
  {
    why: "#756 (core split P4.15g): the sign-up runs in the core (openSignUp, sendSignUp, identity/sign_up/), which takes these steps; the fake's copy of it sends through them, so that tests hold, refuse and count each",
    names: ["accountSetupReadiness", "resumeAccountSetup", "removeAccountLocally"],
  },
  {
    why: "#756 (core split P4.14b): the core's root (session/root/) starts the runtime on a Retry, reads the setups and closes the account's scope when the user is to choose; the fake's copy of it sends through them, so that tests hold, fail and count each",
    names: ["startRuntime", "listOnboarding", "refreshAccountSetup", "deactivateAccountScope"],
  },
  {
    why: "#756 (core split P4.13c): no screen pages the messages itself now; the core reads them for the window, the searches, the links (sharedLinks) and one message (timelineMessage). White Noise's apps have it, and the tests read with it",
    names: ["timelineMessages"],
  },
  {
    why: "#756 (core split P4.11e): the core's composer reads and saves the draft, names who can be mentioned and sends through them (conversation/composer/mdk.rs); the page tells it what is written",
    names: ["selectedMessageDraft", "clearMessageDraftIfRevision", "groupRoster", "sendOutgoingText", "sendDraftMedia"],
  },
  {
    why: "docs/uploads.md: the composer sends media behind the screen (sendDraftMedia); the upload-then-send of a draft stays for a send that has to wait for its answer",
    names: ["uploadDraftAttachments", "sendMessageDraftWithUploads", "releaseDraftUpload"],
  },
  {
    why: "#975 Create profile starts with an empty name (design, UI 15); the Rust command can go in a back-end task",
    names: ["randomProfilePseudonym"],
  },
  {
    why: "docs/remote-signer.md: White Noise's account screen offers no removal of a pairing without asking the signer",
    names: ["removeRemoteSigner"],
  },
  {
    why: "#1021 Hide Diagnostics & improvements until there is a collection service of our own (docs/safety.md)",
    names: ["usageDiagnosticsSettings", "setUsageDiagnosticsConsent"],
  },
  {
    why: "#1003 follows openRelayLiveness; s-m-relays has no one-off read and no reconnect button",
    names: ["accountRelayLiveness", "reconnectRelay"],
  },
  {
    why: "docs/mutations.md: the back end sweeps what expired itself, at once and every 30 seconds (mutations/sweep.rs)",
    names: ["sweepExpiredRetention", "secureDeleteExpired"],
  },
  {
    why: "ui-decisions 115: a message's Downloads and custom-emoji reaction pictures are left out (review F10)",
    names: ["attachmentTransferSnapshot", "reactionAttachment"],
  },
  {
    why: "ui-decisions 117 (a): White Noise calls it and no screen here does yet",
    names: [
      "revalidateChatListIds",
      "setPinnedChatOrder",
      "chatNotificationSettings",
      "forgetGroupLocal",
      "existingDirectConversation",
      "attachmentDownloadPolicy",
      "setAttachmentDownloadPolicy",
      "runOnboarding",
      "proposeOnboardingRecommendedRelays",
      "proposeOnboardingProfile",
      "proposeOnboardingFollows",
    ],
  },
  {
    why: "ui-decisions 117 (b): the app does the same with another command, as White Noise iOS does",
    names: ["unreactFromMessageMatching", "republishKeyPackage", "isUserBlocked", "accountRecoveryStatus", "stickerPack"],
  },
  {
    why: "ui-decisions 117 (c): no White Noise app calls it",
    names: [
      "groupPendingCommit",
      "pendingWelcomeDeliveries",
      "attachmentHandoffProgress",
      "cancelAttachmentHandoff",
      "retiredRelayHosts",
      "setUserSearchFollowStatus",
      "searchCachedUsers",
      "followAvailabilityPage",
      "refreshFollowAvailability",
      "followAvailabilityStatus",
      "cancelFollowAvailability",
      "reportDismissals",
      "attachmentRemovals",
    ],
  },
  {
    why: "#1019: each linking screen starts its own link by code and follows codeLinkChanged, so none reads the state first",
    names: ["codeLinkState"],
  },
  {
    why: "ui-decisions 131 (#473): devices link by QR code only; the link by code runs MDK's pairing in the back end",
    names: ["startDeviceLink", "confirmDeviceLinkMatch", "cancelDeviceLink"],
  },
  {
    why: "#1032: the conversation window's rows carry each message's radio fields (#1030), so no screen reads them apart",
    names: ["radioMessages"],
  },
  {
    why: "#996: the media engine sends the offer, answer and candidates (docs/calls.md); #994 has no media",
    names: ["sendCallSignal"],
  },
  {
    why: "#423 (UI spec U35) is the back end only; #424 shows what each chat waits for, and Turn On Now is another card",
    names: ["accountDevicesActivation"],
  },
];
const allowlisted = new Map(unconsumedAllowlist.flatMap(({ why, names }) => names.map((name) => [name, why] as const)));

/** The app's own code: no tests, no fakes, no fixtures, and not the generated bindings. */
function appSources(): Map<string, string> {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => `src/${file.split(sep).join("/")}`)
    .filter((file) => /\.tsx?$/.test(file));
  return new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
}

const notApp = (file: string) =>
  /\.test\.tsx?$|\/fixtures\.ts$|\/fake\w*\.ts$/.test(file) ||
  file.startsWith("src/backend/fake/") ||
  file === "src/backend/bindings.ts";

/**
 * The commands and events no app file names in code: as a name (`commands.signOut`) or a string (`useBackendEvent("x")`).
 * Comments do not count.
 */
function notConsumedBy(sources: Map<string, string>): string[] {
  // Strings are kept as they are, comments go. A mistake here makes a name look unused, which fails loudly.
  const stringOrComment = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
  const used = new Set<string>();
  for (const [file, text] of sources) {
    if (notApp(file)) continue;
    const code = text.replace(stringOrComment, (_, string: string | undefined) => string ?? " ");
    for (const [word] of code.matchAll(/[A-Za-z_$][\w$]*/g)) used.add(word);
  }
  return [...Object.keys(commands), ...Object.keys(events)].filter((name) => !used.has(name));
}

/** The real front-end side, with `answer` in the place of Rust. */
function tauriBackend(answer: (command: string, args: unknown) => unknown): Backend {
  mockIPC(answer);
  return createTauriBackend();
}

describe("errors", () => {
  it("have a code for each variant, and no other", () => {
    expectTypeOf<(typeof errorCodes)[number]>().toEqualTypeOf<ErrorCode>();
    expect(new Set(errorCodes).size).toBe(errorCodes.length);
  });

  it("carry their code's data, typed", () => {
    expectTypeOf<Extract<CommandError, { code: "MissingKeyPackage" }>>().toEqualTypeOf<{
      code: "MissingKeyPackage";
      account: string;
      reason: "notFound" | "obsoleteOnly";
    }>();
    // Too large for a JavaScript number.
    expectTypeOf<Extract<CommandError, { code: "MediaReferenceEpochUnsettled" }>["sourceEpoch"]>().toEqualTypeOf<string>();
  });
});

describe("a command that can fail", () => {
  it("sends its arguments and answers with the data", async () => {
    const calls: unknown[] = [];
    const backend = tauriBackend((command, args) => {
      calls.push([command, args]);
      return known;
    });
    expect(await backend.commands.normalizeMemberRef("alice")).toEqual({ status: "ok", data: known });
    expect(calls).toEqual([["normalize_member_ref", { memberRef: "alice" }]]);
  });

  it("answers with Rust's error instead of throwing", async () => {
    const error: CommandError = { code: "InvalidIdentity", details: "invalid Nostr public key" };
    const backend = tauriBackend(() => Promise.reject(error));
    expect(await backend.commands.normalizeMemberRef("nobody")).toEqual({ status: "error", error });
  });

  it.each([
    ["text", 'invalid args `memberRef`: invalid type: string "nsec1secret"'],
    ["an object without a code", { message: "nsec1secret" }],
    ["nothing", null],
  ])("throws when the call itself is refused with %s, without repeating it", async (_, reason) => {
    const backend = tauriBackend(() => Promise.reject(reason));
    const thrown = await backend.commands.normalizeMemberRef("nsec1secret").then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(thrown).toEqual(new Error("The back end refused the call."));
  });

  it("throws what is a JavaScript error", async () => {
    const backend = tauriBackend(() => {
      throw new TypeError("broken");
    });
    await expect(backend.commands.normalizeMemberRef("alice")).rejects.toThrow(TypeError);
  });
});

describe("every event and command", () => {
  const notConsumed = notConsumedBy(appSources());

  it("has a consumer in the app, or a line in the allowlist that names the task or decision", () => {
    expect(notConsumed.filter((name) => !allowlisted.has(name))).toEqual([]);
  });

  it("is allowlisted only while nothing uses it, and only if it exists", () => {
    expect([...allowlisted.keys()].filter((name) => !notConsumed.includes(name))).toEqual([]);
  });

  it("is allowlisted with a task, a decision or a document as the reason, once", () => {
    const named = unconsumedAllowlist.flatMap((entry) => entry.names);
    expect(new Set(named).size).toBe(named.length);
    for (const { why } of unconsumedAllowlist) expect(why).toMatch(/#\d+|ui-decisions \d+|docs\/[\w-]+\.md/);
  });

  // Tasks are GitHub issues, not files in the repository, so only decisions and documents are checked to exist.
  it("is allowlisted with a reason that exists: a recorded decision, a document", () => {
    const decisions = readFileSync("docs/ui-decisions.md", "utf8");
    for (const { why } of unconsumedAllowlist) {
      for (const [, item] of why.matchAll(/ui-decisions (\d+)/g)) expect(decisions, why).toMatch(new RegExp(`^### ${item}\\. `, "m"));
      for (const [document] of why.matchAll(/docs\/[\w-]+\.md/g)) expect(existsSync(document), why).toBe(true);
    }
  });

  it("left out of the review's F10 and F12 is recorded as a decision", () => {
    const decisions = readFileSync("docs/ui-decisions.md", "utf8").split(/^### /m);
    const item = (finding: string) => decisions.find((section) => section.includes(`review ${finding}`)) ?? "";
    for (const words of ["AttachmentTransfersView", "reactionAttachment", "ConversationTranscriptExport", "default"])
      expect(item("F10")).toContain(words);
    for (const words of ["ComposerModel.swift", "ConversationMediaPrefetcher.swift"]) expect(item("F12")).toContain(words);
  });

  it("counts a use in code, and not a mention in a comment, a test or the fake", () => {
    const sources = new Map([
      ["src/a.ts", `// listAccounts\nconst x = backend.commands.signOut(id);\nuseBackendEvent("accountRemoved", f);`],
      ["src/a.test.ts", `backend.commands.removeAccount(id);`],
      ["src/backend/fake/index.ts", `eraseAppData: async () => ok(null),`],
    ]);
    const missing = notConsumedBy(sources);
    expect(missing).toEqual(expect.arrayContaining(["listAccounts", "removeAccount", "eraseAppData", "accountsChanged"]));
    expect(missing).not.toContain("signOut");
    expect(missing).not.toContain("accountRemoved");
  });
});

describe("the fake", () => {
  it.each([
    known.accountIdHex,
    known.accountIdHex.toUpperCase(),
    `  ${known.npub} `,
    `nostr:${known.npub}`,
    `marmot://profile/${known.npub}/?from=qr#top`,
    `nostr:marmot://profile/${known.accountIdHex}`,
  ])("finds a person from %s, as Rust does", async (text) => {
    const result = await createFakeBackend().commands.normalizeMemberRef(text);
    expect(result).toEqual({ status: "ok", data: known });
  });

  it.each(["", "  ", "marmot://profile/", "not-a-public-key", "npub1x"])("refuses %j, as Rust does", async (text) => {
    const result = await createFakeBackend().commands.normalizeMemberRef(text);
    expect(result).toEqual(fail({ code: "InvalidIdentity", details: "invalid Nostr public key" }));
  });

  it("can fail in any way a screen has to show", async () => {
    const backend = createFakeBackend({ normalizeMemberRef: async () => fail({ code: "RuntimeBusy" }) });
    expect(await backend.commands.normalizeMemberRef("alice")).toEqual(fail({ code: "RuntimeBusy" }));
  });
});
