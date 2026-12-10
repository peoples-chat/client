// SPDX-License-Identifier: AGPL-3.0-only
// Attachments over the fake, and what the real commands send. After the rules of MDK v0.19.0's
// crates/marmot-uniffi/src/commands/attachment_{access,controls,history}.rs and of
// whitenoise-ios/whitenoise-ios/Core/MarmotClient+Attachments.swift.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  type AttachmentPlace,
  AttachmentReadError,
  acquireAttachment,
  attachmentPreview,
  canAwait,
  failureOffersRetry,
  fetchAttachment,
  findAttachment,
  galleryEntries,
  keptAttachment,
  needsRetry,
  reportConnectivity,
  tapDemand,
} from "./attachments";
import type {
  AttachmentLocalAsset,
  AttachmentLocalTarget,
  AttachmentTransferSnapshot,
  AttachmentTransferState,
  MediaAttachmentOutcome,
  MediaAttachmentReference,
  OpenCommandResult,
  SubscriptionMessage,
} from "./backend";
import { createFakeBackend, fail, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows nobody");

afterEach(() => {
  clearMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ana = "2".padStart(32, "0");

async function data<Data>(answer: Promise<OpenCommandResult<Data>>): Promise<Data> {
  const result = await answer;
  if (result.status === "error") throw new Error(result.error.code);
  return result.data;
}

const reference = (mediaType: string, locator = "https://media.example/a"): MediaAttachmentReference => ({
  locators: [{ kind: "blossom-v1", value: locator }],
  ciphertextSha256: "11".repeat(32),
  plaintextSha256: "22".repeat(32),
  nonceHex: "33".repeat(12),
  fileName: "a.bin",
  mediaType,
  version: "v1",
  sourceEpoch: "1",
  sourceEpochIdentity: null,
  dim: null,
  thumbhash: null,
});

const accepted = (attachmentIndex: number, mediaType: string, locator?: string): MediaAttachmentOutcome => ({
  type: "accepted",
  attachmentIndex,
  reference: reference(mediaType, locator),
});

const rejected = (attachmentIndex: number): MediaAttachmentOutcome => ({
  type: "rejected",
  attachmentIndex,
  rejection: { kind: "missingField", detail: "" },
});

async function open(...media: MediaAttachmentOutcome[]) {
  const backend = createFakeBackend();
  const { commands } = backend;
  const { scopeId } = await data(commands.activateAccountScope(alice?.npub ?? ""));
  const all = media.length > 0 ? media : [accepted(0, "image/png"), accepted(1, "video/mp4")];
  const message = backend.receiveEvent(ana, { timeline: { plaintext: "", media: all } });
  const target = (attachmentIndex: number): AttachmentLocalTarget => ({
    messageIdHex: message,
    sourceMessageIdHex: message,
    attachmentIndex,
  });
  const place = (attachmentIndex: number): AttachmentPlace => ({ scopeId, groupIdHex: ana, target: target(attachmentIndex) });
  const state = async (attachmentIndex: number) =>
    (await data(commands.attachmentTransferSnapshot(scopeId, ana, [target(attachmentIndex)]))).items[0]?.state;
  await data(commands.setMediaConnectivity(true));
  return { backend, commands, scopeId, message, target, place, state };
}

const code = async (failing: Promise<unknown>) => {
  const error = await failing.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof AttachmentReadError ? error.code : error;
};

describe("an attachment", () => {
  it("is downloaded when it is asked for, and then has an address", async () => {
    const { backend, place, state } = await open();
    expect(await state(0)).toBe("notRequested");
    expect(await keptAttachment(backend, place(0), "image/png")).toBeNull();
    const fetched = await acquireAttachment(backend, place(0), "image/png", "automatic");
    expect(fetched).toMatchObject({ byteCount: 48_000, wasLocal: false });
    expect(fetched.url).toMatch(/^data:image/);
    expect(await state(0)).toBe("ready");
    expect(await acquireAttachment(backend, place(0), "image/png", "automatic")).toMatchObject({ wasLocal: true });
    expect(backend.calls("requestAutomaticAttachment")).toHaveLength(1);
  });

  it("that was sent from here is kept", async () => {
    const { backend, scopeId } = await open();
    const media = [accepted(0, "audio/ogg")];
    const message = backend.receiveEvent(ana, { timeline: { sender: alice.accountIdHex, plaintext: "", media } });
    const target = { messageIdHex: message, sourceMessageIdHex: message, attachmentIndex: 0 };
    const kept = await keptAttachment(backend, { scopeId, groupIdHex: ana, target }, "audio/ogg");
    expect(kept?.url).toMatch(/^data:audio\/wav;base64,/);
  });

  it("is not shown when it is too large for a preview", async () => {
    const { backend, commands, scopeId, place, target } = await open();
    await fetchAttachment(backend, place(0), "explicit");
    const limited = acquireAttachment(backend, place(0), "image/png", "automatic", { previewByteLimit: 1000 });
    expect(await limited.catch((error: unknown) => error)).toMatchObject({ code: "previewLimitExceeded", byteCount: 48_000 });
    const assets = await data(commands.attachmentLocalAssets(scopeId, ana, [target(0), target(1), target(0)]));
    expect(assets.map(({ byteCount }) => byteCount)).toEqual([48_000, 0, 48_000]);
    backend.commands.attachmentLocalAssets = async () => ({
      status: "ok",
      data: [{ reference: "1:a:b", byteCount: 512 * 1024 * 1024 + 1 }],
    });
    expect(await code(keptAttachment(backend, place(0), "image/png"))).toBe("tooLarge");
  });

  it("that went while it was fetched is stale", async () => {
    const { backend, place } = await open();
    backend.commands.attachmentLocalAssets = async () => ({ status: "ok", data: [{ reference: null, byteCount: 0 }] });
    expect(await code(acquireAttachment(backend, place(0), "image/png", "explicit"))).toBe("stale");
  });
});

describe("a demand", () => {
  it("that is automatic stays within what the user allows", async () => {
    const { backend, commands, scopeId, place, state } = await open();
    await data(commands.setMediaAutoDownload(scopeId, "video", "never"));
    expect(await code(fetchAttachment(backend, place(1), "automatic"))).toBe("unavailable");
    expect(await state(1)).toBe("notRequested");
    await fetchAttachment(backend, place(1), "explicit");
    expect(await state(1)).toBe("ready");

    await data(commands.setMediaConnectivity(false));
    expect(await code(fetchAttachment(backend, place(0), "automatic"))).toBe("unavailable");
  });

  it("that is a tap starts nothing again, and a retry does", async () => {
    const { backend, place, state, target } = await open();
    for (const ended of ["failed", "cancelled", "removed", "retryExhausted"] as const) {
      backend.setAttachment(ana, target(0), { state: ended });
      expect(await code(fetchAttachment(backend, place(0), tapDemand(false)))).toBe("unavailable");
      expect(await state(0)).toBe(ended);
      await fetchAttachment(backend, place(0), tapDemand(true));
      expect(await state(0)).toBe("ready");
    }
    expect([failureOffersRetry("automatic"), failureOffersRetry("explicit"), failureOffersRetry("retry")]).toEqual([
      false,
      true,
      true,
    ]);
  });

  it("ends with the state that ends its download", async () => {
    const { backend, place, target } = await open();
    backend.holdDownloads(true);
    for (const [status, expected] of [
      [{ state: "storageBlocked" }, "storageBlocked"],
      [{ state: "failed", attempt: 1 }, "failed"],
      [{ state: "retryExhausted", attempt: 9 }, "failed"],
      [{ state: "paused" }, "unavailable"],
      // #466: put off, or failed, before it ever started: there is no key here.
      [{ state: "retryScheduled", attempt: 0, keyUnavailable: true }, "noKey"],
      [{ state: "failed", attempt: 0, keyUnavailable: true }, "noKey"],
    ] as const) {
      backend.setAttachment(ana, target(0), { state: "notRequested", attempt: 0, keyUnavailable: false });
      const fetching = fetchAttachment(backend, place(0), "explicit");
      await vi.waitFor(() => expect(backend.openSubscriptions()).toHaveLength(1));
      backend.setAttachment(ana, target(0), status);
      expect(await code(fetching)).toBe(expected);
      expect(backend.openSubscriptions(), "nothing is followed any more").toHaveLength(0);
    }
  });

  it("that is automatic says at once when there is no key, or the download failed before", async () => {
    const { backend, place, target } = await open();
    backend.setAttachment(ana, target(0), { state: "retryScheduled", attempt: 0, keyUnavailable: true });
    expect(await code(fetchAttachment(backend, place(0), "automatic"))).toBe("noKey");
    backend.setAttachment(ana, target(0), { state: "failed", attempt: 3, keyUnavailable: false });
    expect(await code(fetchAttachment(backend, place(0), "automatic"))).toBe("failed");
    expect(backend.openSubscriptions()).toHaveLength(0);
  });

  it("is waited for until the caller stops, which stops no download", async () => {
    const { backend, place, state } = await open();
    backend.holdDownloads(true);
    const controller = new AbortController();
    const fetching = fetchAttachment(backend, place(0), "explicit", controller.signal);
    await vi.waitFor(() => expect(backend.openSubscriptions()).toHaveLength(1));
    controller.abort();
    await expect(fetching).rejects.toThrow("aborted");
    expect(backend.openSubscriptions()).toHaveLength(0);
    expect(await state(0)).toBe("downloading");
    backend.holdDownloads(false);
    expect(await state(0)).toBe("ready");
  });

  it("that is under way ends with the account", async () => {
    const { backend, commands, place } = await open();
    backend.holdDownloads(true);
    const fetching = fetchAttachment(backend, place(0), "explicit");
    await vi.waitFor(() => expect(backend.openSubscriptions()).toHaveLength(1));
    const [{ subId } = { subId: "" }] = backend.openSubscriptions();
    backend.endSubscription(subId);
    await data(commands.activateAccountScope(bob.npub));
    expect(await code(fetching)).toBe("unavailable");
  });

  it("knows every state", () => {
    const table: Record<AttachmentTransferState, [boolean, boolean]> = {
      unavailable: [false, false],
      notRequested: [false, false],
      queued: [true, false],
      downloading: [true, false],
      verifyingCiphertext: [true, false],
      decrypting: [true, false],
      verifyingPlaintext: [true, false],
      ready: [true, false],
      retryScheduled: [true, false],
      failed: [false, true],
      cancelled: [false, true],
      paused: [false, false],
      removed: [false, true],
      policyBlocked: [false, true],
      previouslyAcquiredUnavailable: [false, true],
      completedUnretained: [false, true],
      retryExhausted: [false, true],
      storageBlocked: [false, false],
      cleanedBySetting: [false, true],
    };
    for (const [state, expected] of Object.entries(table)) {
      expect([canAwait(state as AttachmentTransferState), needsRetry(state as AttachmentTransferState)], state).toEqual(expected);
    }
  });
});

describe("transfers", () => {
  it("are followed, controlled, and removed for good", async () => {
    const { backend, commands, scopeId, target, state } = await open();
    backend.holdDownloads(true);
    const seen: SubscriptionMessage<AttachmentTransferSnapshot>[] = [];
    const channel = backend.channel<AttachmentTransferSnapshot>((message) => {
      seen.push(message);
      // As the front end: the next update comes once this one is answered.
      if (message.type === "update") void commands.ackSubscription(message.subId);
    });
    const { subId, snapshot } = await data(commands.openAttachmentTransfers(scopeId, ana, [target(0), target(9)], channel));
    expect(snapshot.items.map((item) => item.state)).toEqual(["notRequested", "unavailable"]);
    const started = await data(commands.requestExplicitAttachment(scopeId, ana, target(0)));
    expect(seen).toMatchObject([
      { type: "update", subId, data: { items: [{ state: "downloading", attempt: 1, received: 12_000, total: 48_000 }, {}] } },
    ]);
    expect(await data(commands.controlAttachment(scopeId, started ?? "", "retry"))).toBe(false);
    expect(await data(commands.controlAttachment(scopeId, started ?? "", "cancel"))).toBe(true);
    expect(await state(0)).toBe("cancelled");
    expect(await data(commands.controlAttachment(scopeId, started ?? "", "retry"))).toBe(true);
    backend.holdDownloads(false);
    expect(seen.map((message) => message.type === "update" && message.data.items[0]?.state)).toEqual([
      "downloading",
      "cancelled",
      "downloading",
      "ready",
    ]);
    expect(await data(commands.controlAttachment(scopeId, started ?? "", "remove"))).toBe(true);
    expect(await state(0)).toBe("removed");
    expect(await data(commands.requestExplicitAttachment(scopeId, ana, target(0)))).toBeNull();
    expect(await data(commands.downloadAttachmentAgain(scopeId, ana, target(0)))).toBe(started);
    expect(await data(commands.controlAttachment(scopeId, "1:ab:0", "retry"))).toBe(false);
    expect(await commands.controlAttachment(scopeId, "bad", "retry")).toMatchObject({ error: { code: "Runtime" } });

    // The message goes, and its attachment with it.
    const before = seen.length;
    backend.removeMessage(ana, target(0).messageIdHex);
    expect(seen[before]).toMatchObject({ data: { items: [{ state: "unavailable" }, {}] } });
    await commands.closeSubscription(subId);
    expect(backend.openSubscriptions()).toEqual([]);
  });
});

describe("the history", () => {
  it("has the newest first, keeps places, and says what changed", async () => {
    const { backend, commands, scopeId, message } = await open(accepted(0, "image/png"), rejected(1), accepted(2, "text/plain"));
    const newer = backend.receiveEvent(ana, { timeline: { plaintext: "", media: [accepted(0, "audio/ogg")] } });
    const first = await data(commands.attachmentHistoryPage(scopeId, ana, 2, null));
    if (first.type !== "page") throw new Error(first.type);
    expect(first.entries.map(({ messageIdHex, category }) => [messageIdHex, category])).toEqual([
      [newer, "audio"],
      [message, "image"],
    ]);
    expect(first.hasMore).toBe(true);
    const second = await data(commands.attachmentHistoryPage(scopeId, ana, 100, first.nextCursor));
    if (second.type !== "page") throw new Error(second.type);
    expect(second.entries.map(({ category, attachment }) => [category, attachment.attachmentIndex])).toEqual([
      ["rejected", 1],
      ["file", 2],
    ]);
    expect([second.hasMore, second.nextCursor]).toEqual([false, null]);

    const change = async () => (await data(commands.attachmentHistoryVersion(scopeId, ana, first.version))).change;
    expect(await change()).toBe("unchanged");
    expect((await data(commands.attachmentHistoryVersion(scopeId, ana, null))).change).toBeNull();
    const added = backend.receiveEvent(ana, { timeline: { plaintext: "", media: [accepted(0, "audio/ogg")] } });
    expect(await change()).toBe("additions");
    expect(await data(commands.attachmentHistoryPage(scopeId, ana, 2, first.nextCursor))).toMatchObject({ type: "page" });
    backend.removeMessage(ana, newer);
    expect(await change()).toBe("restartRequired");
    expect(await data(commands.attachmentHistoryPage(scopeId, ana, 2, first.nextCursor))).toEqual({ type: "restartRequired" });
    expect(await findAttachment(backend, scopeId, ana, added, 0)).toMatchObject({ messageIdHex: added });

    for (const limit of [0, 101]) {
      expect(await data(commands.attachmentHistoryPage(scopeId, ana, limit, null))).toEqual({ type: "invalidLimit" });
    }
    const other = "3".padStart(32, "0");
    for (const [group, cursor] of [[other, first.nextCursor], [ana, "999"]] as const) {
      expect(await data(commands.attachmentHistoryPage(scopeId, group, 2, cursor))).toEqual({ type: "cursorMismatch" });
    }
    expect((await data(commands.attachmentHistoryVersion(scopeId, ana, "999"))).change).toBe("restartRequired");
  });

  it("leaves custom emoji out of a gallery without stopping at them", async () => {
    const { backend, scopeId, message } = await open(accepted(3, "image/png"));
    const locator = "https://media.example/wave";
    const tags = [{ values: ["emoji", "wave", locator] }];
    for (let count = 0; count < 120; count += 1) {
      backend.receiveEvent(ana, { timeline: { plaintext: ":wave:", tags, media: [accepted(0, "image/png", locator)] } });
    }
    const preview = await attachmentPreview(backend, scopeId, ana);
    expect(backend.calls("attachmentHistoryPage")).toHaveLength(2);
    expect(preview.entries.some(({ role }) => role === "inlineEmoji")).toBe(true);
    expect(galleryEntries(preview.entries).map(({ messageIdHex, attachment }) => [messageIdHex, attachment.attachmentIndex])).toEqual([
      [message, 3],
    ]);
    const since = await data(backend.commands.attachmentHistoryVersion(scopeId, ana, preview.version));
    expect(since.change).toBe("unchanged");
  });

  it("finds the place of a quoted attachment, or that there is none", async () => {
    const { backend, scopeId, message, target } = await open(rejected(0), accepted(1, "image/png"));
    expect(await findAttachment(backend, scopeId, ana, message, 1)).toEqual(target(1));
    expect(await findAttachment(backend, scopeId, ana, message, 0)).toBeNull();
    expect(await findAttachment(backend, scopeId, ana, "ab".repeat(32), 0)).toBeNull();
    // An interrupted search does not say that there is none.
    backend.commands.attachmentHistoryPage = async () => ({ status: "ok", data: { type: "restartRequired" } });
    expect(await code(findAttachment(backend, scopeId, ana, message, 1))).toBe("stale");
    const aborted = findAttachment(backend, scopeId, ana, message, 1, AbortSignal.abort());
    await expect(aborted).rejects.toThrow("aborted");
  });

  it("is searched for half a minute at most", async () => {
    vi.useFakeTimers();
    const { backend, scopeId, message } = await open();
    backend.commands.attachmentHistoryPage = async () => {
      vi.advanceTimersByTime(11_000);
      return { status: "ok", data: { type: "page", entries: [], version: "1", nextCursor: "2", hasMore: true } };
    };
    expect(await code(findAttachment(backend, scopeId, ana, message, 0))).toBe("unavailable");
  });
});

describe("a copy for another app", () => {
  it("is lent, cancelled and released", async () => {
    const { backend, commands, scopeId, target, place } = await open();
    const lend = (name: string, index = 0) => commands.openAttachmentHandoff(scopeId, ana, target(index), name);
    expect(await data(lend("a"))).toEqual({ type: "notHeld" });
    await fetchAttachment(backend, place(0), "explicit");
    const opened = await data(lend("a"));
    if (opened.type !== "opened") throw new Error(opened.type);
    expect(opened.handoff).toMatchObject({ byteCount: 48_000, fileName: "a.bin", mediaType: "image/png" });
    expect(await data(commands.releaseAttachmentHandoff(opened.handoff.lease))).toBe("released");
    expect(await data(commands.releaseAttachmentHandoff("bad"))).toBe("rejected");

    const copying = lend("b");
    const progress = commands.attachmentHandoffProgress(scopeId, "b");
    expect(await data(progress)).toEqual({ copiedBytes: 0 });
    expect(await lend("")).toMatchObject({ error: { code: "Runtime" } });
    await copying;
    expect(await data(commands.attachmentHandoffProgress(scopeId, "b"))).toBeNull();
    const cancelled = lend("c");
    void commands.cancelAttachmentHandoff(scopeId, "c");
    expect(await data(cancelled)).toEqual({ type: "cancelled" });
    await data(commands.cancelAttachmentHandoff(scopeId, "unknown"));
  });
});

describe("limits and preferences", () => {
  it("are an account's own, and tell the screens", async () => {
    const { backend, commands, scopeId } = await open();
    let told = 0;
    await backend.listen("attachmentPermissionChanged", () => {
      told += 1;
    });
    const policy = await data(commands.attachmentDownloadPolicy(scopeId));
    const changed = { ...policy, automatic: false, retainedBytes: 8 * 1024 ** 3 };
    await data(commands.setAttachmentDownloadPolicy(scopeId, changed));
    expect(await data(commands.attachmentDownloadPolicy(scopeId))).toEqual({ ...changed, automatic: true });
    expect(await commands.setAttachmentDownloadPolicy(scopeId, { ...policy, transferLimit: 0 })).toMatchObject({
      error: { code: "InvalidMediaReference" },
    });
    expect((await data(commands.setMediaAutoDownload(scopeId, "image", "wifiOnly"))).image).toBe("wifiOnly");
    expect((await data(commands.resetMediaAutoDownload(scopeId))).image).toBe("wifiAndCellular");
    await data(commands.setMediaConnectivity(true));
    expect(told, "the connection did not change").toBe(3);

    await data(commands.setMediaAutoDownload(scopeId, "audio", "never"));
    const other = await data(commands.activateAccountScope(bob.npub));
    expect((await data(commands.mediaAutoDownload(other.scopeId))).audio).toBe("wifiAndCellular");
  });

  it("follow the connection of the web view", async () => {
    const backend = createFakeBackend();
    const line = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const stop = reportConnectivity(backend);
    line.mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));
    line.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    stop();
    window.dispatchEvent(new Event("offline"));
    expect(backend.calls("setMediaConnectivity")).toEqual([[true], [false], [true]]);
  });
});

describe("a command", () => {
  it("is refused with bad places, after a switch of accounts, and reads wait while the runtime is suspended", async () => {
    const { backend, commands, scopeId, target, place } = await open();
    await fetchAttachment(backend, place(0), "explicit");
    const many = Array.from({ length: 65 }, () => target(0));
    const bad = { ...target(0), messageIdHex: "zz" };
    for (const answer of [
      commands.attachmentLocalAssets(scopeId, ana, many),
      commands.attachmentTransferSnapshot(scopeId, ana, many),
      commands.attachmentLocalAssets(scopeId, ana, [bad]),
      commands.requestExplicitAttachment(scopeId, ana, bad),
      commands.reactionAttachment(scopeId, ana, "zz"),
    ]) {
      expect(await answer).toMatchObject({ error: { code: "InvalidMediaReference" } });
    }
    expect(await commands.attachmentHistoryPage(scopeId, "", 1, null)).toMatchObject({ error: { code: "InvalidHex" } });
    expect(await data(commands.reactionAttachment(scopeId, ana, "ab".repeat(32)))).toBeNull();

    const channel = backend.channel(() => {});
    const reads = () => [
      commands.attachmentLocalAssets(scopeId, ana, []),
      commands.requestAutomaticAttachment(scopeId, ana, target(1)),
      commands.attachmentTransferSnapshot(scopeId, ana, []),
      commands.openAttachmentTransfers(scopeId, ana, [], channel),
      commands.attachmentHistoryPage(scopeId, ana, 1, null),
      commands.attachmentHistoryVersion(scopeId, ana, null),
      commands.reactionAttachment(scopeId, ana, "ab".repeat(32)),
      commands.attachmentDownloadPolicy(scopeId),
    ];
    const asked = () => [
      commands.requestExplicitAttachment(scopeId, ana, target(0)),
      commands.downloadAttachmentAgain(scopeId, ana, target(0)),
      commands.controlAttachment(scopeId, "1:ab:0", "cancel"),
      commands.openAttachmentHandoff(scopeId, ana, target(0), "a"),
    ];
    const local = () => [
      commands.mediaAutoDownload(scopeId),
      commands.setMediaAutoDownload(scopeId, "image", "never"),
      commands.resetMediaAutoDownload(scopeId),
      commands.attachmentHandoffProgress(scopeId, "a"),
      commands.cancelAttachmentHandoff(scopeId, "a"),
    ];
    backend.setRuntimePhase("suspended");
    for (const answer of await Promise.all(reads())) expect(answer).toMatchObject({ error: { code: "runtimeUnavailable" } });
    for (const answer of await Promise.all(asked())) expect(answer.status).toBe("ok");
    for (const answer of await Promise.all(local())) expect(answer.status).toBe("ok");
    backend.setRuntimePhase("running");
    await commands.activateAccountScope(bob.npub);
    for (const answer of await Promise.all([...reads(), ...asked(), ...local()])) {
      expect(answer).toMatchObject({ error: { code: "scopeClosed" } });
    }
  });

  it("sends what Rust expects, and attachments are addresses of Rust's", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return null;
    });
    const backend = createTauriBackend();
    const { commands } = backend;
    const scopeId = "7";
    const target = { messageIdHex: "aa", sourceMessageIdHex: "bb", attachmentIndex: 3 };
    const policy = { automatic: true, retainedBytes: 1, diskReserve: 2, transferLimit: 3 };
    await commands.attachmentLocalAssets(scopeId, "ab", [target]);
    await commands.requestAutomaticAttachment(scopeId, "ab", target);
    await commands.requestExplicitAttachment(scopeId, "ab", target);
    await commands.downloadAttachmentAgain(scopeId, "ab", target);
    await commands.controlAttachment(scopeId, "ref", "remove");
    await commands.attachmentTransferSnapshot(scopeId, "ab", [target]);
    await commands.openAttachmentTransfers(scopeId, "ab", [target], "c");
    await commands.attachmentHistoryPage(scopeId, "ab", 5, "9");
    await commands.attachmentHistoryVersion(scopeId, "ab", "9");
    await commands.reactionAttachment(scopeId, "ab", "cc");
    await commands.openAttachmentHandoff(scopeId, "ab", target, "one");
    await commands.attachmentHandoffProgress(scopeId, "one");
    await commands.cancelAttachmentHandoff(scopeId, "one");
    await commands.releaseAttachmentHandoff("lease");
    await commands.attachmentDownloadPolicy(scopeId);
    await commands.setAttachmentDownloadPolicy(scopeId, policy);
    await commands.mediaAutoDownload(scopeId);
    await commands.setMediaAutoDownload(scopeId, "document", "wifiOnly");
    await commands.resetMediaAutoDownload(scopeId);
    await commands.setMediaConnectivity(true);
    const chat = { scopeId, groupIdHex: "ab" };
    expect(calls).toEqual([
      ["attachment_local_assets", { ...chat, targets: [target] }],
      ["request_automatic_attachment", { ...chat, target }],
      ["request_explicit_attachment", { ...chat, target }],
      ["download_attachment_again", { ...chat, target }],
      ["control_attachment", { scopeId, reference: "ref", control: "remove" }],
      ["attachment_transfer_snapshot", { ...chat, targets: [target] }],
      ["open_attachment_transfers", { ...chat, targets: [target], channel: "c" }],
      ["attachment_history_page", { ...chat, limit: 5, cursor: "9" }],
      ["attachment_history_version", { ...chat, since: "9" }],
      ["reaction_attachment", { ...chat, reactionMessageIdHex: "cc" }],
      ["open_attachment_handoff", { ...chat, target, handoffId: "one" }],
      ["attachment_handoff_progress", { scopeId, handoffId: "one" }],
      ["cancel_attachment_handoff", { scopeId, handoffId: "one" }],
      ["release_attachment_handoff", { lease: "lease" }],
      ["attachment_download_policy", { scopeId }],
      ["set_attachment_download_policy", { scopeId, policy }],
      ["media_auto_download", { scopeId }],
      ["set_media_auto_download", { scopeId, mediaType: "document", level: "wifiOnly" }],
      ["reset_media_auto_download", { scopeId }],
      ["set_media_connectivity", { online: true }],
    ]);
    vi.stubGlobal("__TAURI_INTERNALS__", {
      convertFileSrc: (path: string, scheme: string) => `${scheme}://localhost/${encodeURIComponent(path)}`,
    });
    expect(backend.attachmentUrl(scopeId, "ab", target, "1:cc:dd", "video/mp4")).toBe(
      "attachment://localhost/7%2Fab%2Faa%2Fbb%2F3%2F1%3Acc%3Add%2Fvideo%2Fmp4",
    );
    // The bytes of an attachment do not cross.
    expectTypeOf<keyof AttachmentLocalAsset>().toEqualTypeOf<"reference" | "byteCount">();
  });

  it("answers with its errors, typed", async () => {
    const mode = fail({ code: "AttachmentModeRequired" });
    mockIPC(() => Promise.reject(mode.error));
    const target = { messageIdHex: "aa", sourceMessageIdHex: "bb", attachmentIndex: 3 };
    expect(await createTauriBackend().commands.requestAutomaticAttachment("1", "ab", target)).toEqual(mode);
    const { backend, commands, scopeId, target: at } = await open();
    backend.fail("openAttachmentHandoff", { code: "StorageFull", details: "" });
    expect(await commands.openAttachmentHandoff(scopeId, ana, at(0), "a")).toMatchObject({ error: { code: "StorageFull" } });
  });
});
