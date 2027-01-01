// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: RelaysViewModelTests (RelayEndpointPreflight), KeyPackagesPresentationTests,
// ManageStoragePresentationTests, NotificationPreviewStoreTests, MutedChatMentionsStoreTests, DeviceDiagnosticsConsentTests.
import { describe, expect, it } from "vitest";
import type {
  AccountKeyPackage,
  AttachmentStorageUsage,
  RelayLiveness,
  RetainedAttachmentSummary,
  UsageDiagnosticsStatus,
} from "../../../backend/backend";
import { t } from "../../../i18n";
import {
  appendPage,
  attachmentId,
  attachmentTitle,
  canAddRelay,
  computerPresets,
  cutoffDate,
  defaultLevels,
  developerMode,
  downloadPresets,
  presetLevels,
  presetOf,
  emptyPages,
  exporterSummary,
  hasMore,
  isDefaultLevels,
  keepNeedsConfirmation,
  keepResult,
  keyPackagesShown,
  mediaUses,
  migrationNotice,
  serverHost,
  normalizedRelayUrl,
  relayName,
  relayState,
  republished,
  unpublishedCard,
  previewExample,
  receivedBefore,
  rejectionText,
  relayTime,
  setDeveloperMode,
  shortHex,
  shownRelays,
  storageUsage,
  usageRefreshDelay,
  validatedRelays,
} from "./rules";
import { kindOf } from "../../../backend/fake/kinds";

const memory = (entries: Record<string, string> = {}) => {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
};

describe("relay addresses", () => {
  // whitenoise-ios RelaySettingsTests.swift: relayInputRequiresPublicSecureWebsocketDestinations,
  // relayNormalizationDeduplicatesSchemeAndHostCase and relayNormalizationRejectsUserinfoAndBoundsInput (#947).
  it.each([
    ["wss://relay.example", "wss://relay.example"],
    ["  wss://relay.example.com  ", "wss://relay.example.com"],
    ["WSS://Relay.DAMUS.IO/Nostr?Token=ABC", "wss://relay.damus.io/Nostr?Token=ABC"],
    ["wss://relay.example/path?q=token#frag", "wss://relay.example/path?q=token"],
    ["wss://relay.example:443/path", "wss://relay.example:443/path"],
    ["  ws://relay.example  ", null],
    ["ws://localhost:7777", null],
    ["wss://localhost", null],
    ["wss://127.0.0.1", null],
    ["wss://10.0.0.1", null],
    ["wss://192.168.1.20", null],
    ["wss://[::1]", null],
    ["https://relay.example", null],
    ["relay.example", null],
    ["wss://", null],
    ["wss:// ", null],
    ["ws://\n", null],
    ["wss://user:pass@relay.example", null],
    ["wss://relay.damus.io@evil.example", null],
    ["wss://relay one.example", null],
    ["", null],
  ])("%j is %s", (typed, normalized) => {
    expect(normalizedRelayUrl(typed)).toBe(normalized);
  });

  it("is at most 2,048 bytes long", () => {
    expect(normalizedRelayUrl(`wss://relay.example/${"a".repeat(4096)}`)).toBeNull();
    const longest = `wss://relay.example/${"a".repeat(2048 - "wss://relay.example/".length)}`;
    expect(normalizedRelayUrl(longest)).toBe(longest);
    expect(normalizedRelayUrl(`${longest}a`)).toBeNull();
  });

  it("adds only a new address, and only one iOS would", () => {
    expect(canAddRelay(" WSS://Relay.Example.com ", ["wss://relay.example.com"])).toBe(false);
    expect(canAddRelay("wss://other.example", ["wss://relay.example.com"])).toBe(true);
    expect(canAddRelay("ws://other.example", ["wss://relay.example.com"])).toBe(false);
    expect(canAddRelay("wss://192.168.0.2", [])).toBe(false);
    expect(canAddRelay("nothing", [])).toBe(false);
  });

  const allowed = (endpoint: string, normalizedEndpoint = endpoint) => ({
    endpoint,
    normalizedEndpoint,
    policy: "allowed" as const,
  });

  it("keeps the back end's spelling, once each", () => {
    const inputs = ["wss://a.example", "wss://A.example", "wss://b.example"];
    const answer = [allowed(inputs[0] ?? ""), allowed(inputs[1] ?? "", "wss://a.example"), allowed(inputs[2] ?? "")];
    expect(validatedRelays(inputs, answer)).toEqual({ relays: ["wss://a.example", "wss://b.example"] });
  });

  it("refuses the whole list for one address that is not allowed, and names it", () => {
    const inputs = ["wss://a.example", "wss://relay.retired.example"];
    const answer = [
      allowed("wss://a.example"),
      { endpoint: "wss://relay.retired.example", normalizedEndpoint: null, policy: "retired" as const },
    ];
    const checked = validatedRelays(inputs, answer);
    expect(checked).toEqual({ rejection: { policy: "retired", relay: "wss://relay.retired.example" } });
    if ("rejection" in checked) {
      expect(rejectionText(checked.rejection, t)).toBe("wss://relay.retired.example is a retired relay.");
    }
    expect(rejectionText({ policy: "unsafe", relay: "ws://a.example" }, t)).toBe("ws://a.example isn't safe to connect to.");
    expect(rejectionText({ policy: "invalid", relay: "x" }, t)).toBe("x isn't a valid relay URL.");
  });

  it("refuses an answer that does not match what was asked", () => {
    const incomplete = { rejection: { policy: null, relay: null } };
    expect(validatedRelays(["wss://a.example"], [])).toEqual(incomplete);
    expect(validatedRelays(["wss://a.example"], [allowed("wss://b.example")])).toEqual(incomplete);
    expect(validatedRelays(["wss://a.example"], [{ ...allowed("wss://a.example"), normalizedEndpoint: null }])).toEqual({
      rejection: { policy: null, relay: "wss://a.example" },
    });
    expect(rejectionText({ policy: null, relay: null }, t)).toBe("Relay validation returned an incomplete result.");
  });

  it("shows four relays at most, without control characters", () => {
    expect(shownRelays(["wss://a\u0000.example", "wss://b", "wss://c", "wss://d", "wss://e"])).toBe(
      "wss://a.example, wss://b, wss://c, wss://d",
    );
  });
});

describe("key packages", () => {
  const record = (change: Partial<AccountKeyPackage>): AccountKeyPackage => ({
    accountIdHex: "aa",
    keyPackageId: "id",
    keyPackageRefHex: "ref",
    keyPackageEventId: "e1",
    publishedAt: 100,
    keyPackageBytes: 620,
    sourceRelays: [],
    local: true,
    relay: true,
    localState: "current",
    ...change,
  });

  it("finds the current one by its state, not by its time", () => {
    const shown = keyPackagesShown([
      record({ keyPackageEventId: "newer", keyPackageRefHex: "other", publishedAt: 300, localState: "notLocal" }),
      record({ keyPackageEventId: "mine", publishedAt: 100 }),
    ]);
    expect(shown.current).toEqual({ identifier: "mine", publishedAt: 100, bytes: 620 });
    expect(shown.others.map(({ keyPackageEventId }) => keyPackageEventId)).toEqual(["newer"]);
  });

  it("lists others newest first, once each, and only those on relays", () => {
    const shown = keyPackagesShown([
      record({ keyPackageEventId: "mine" }),
      record({ keyPackageEventId: "b", keyPackageRefHex: "rb", publishedAt: 200, localState: "notLocal" }),
      record({ keyPackageEventId: "b", keyPackageRefHex: "rb", publishedAt: 200, localState: "notLocal" }),
      record({ keyPackageEventId: "a", keyPackageRefHex: "ra", publishedAt: 200, localState: "retainedPrivateMaterial" }),
      record({ keyPackageEventId: "c", keyPackageRefHex: "rc", publishedAt: 300, relay: false, localState: "pendingReplacement" }),
      record({ keyPackageEventId: "d", keyPackageRefHex: "rd", publishedAt: 400, localState: "notLocal" }),
    ]);
    expect(shown.others.map(({ keyPackageEventId }) => keyPackageEventId)).toEqual(["d", "a", "b"]);
  });

  it("has no current one without one in that state; a blank event id stands for the reference", () => {
    expect(keyPackagesShown([record({ localState: "notLocal" })]).current).toBeNull();
    const unpublished = keyPackagesShown([record({ keyPackageEventId: "" })]);
    expect(unpublished.current?.identifier).toBe("");
    expect(keyPackagesShown([]).current).toBeNull();
  });

  it("shortens long identifiers as White Noise does", () => {
    expect(shortHex("0123456789abcdef0123")).toBe("01234567…ef0123");
    expect(shortHex("0123456789abcd")).toBe("0123456789abcd");
    expect(shortHex("abcdef")).toBe("abcdef");
    expect(shortHex("a".repeat(100))).toBe("aaaaaaaa…aaaaaa");
  });

  it("takes only a time a date can be", () => {
    expect(relayTime(0)).toBeNull();
    expect(relayTime(Number.NaN)).toBeNull();
    expect(relayTime(1_700_000_000)?.toISOString()).toBe("2023-11-14T22:13:20.000Z");
    expect(relayTime(Number.MAX_SAFE_INTEGER)).not.toBeNull();
  });
});

describe("the device's notification choices", () => {
  it("gives the example each mode delivers", () => {
    expect(previewExample("senderAndMessage", t)).toBe("Mom: Good morning!");
    expect(previewExample("senderOnly", t)).toBe("Mom sent a message");
    expect(previewExample("generic", t)).toBe("New encrypted message");
  });
});

describe("auto-download", () => {
  it("offers the reset only away from the defaults", () => {
    expect(isDefaultLevels(defaultLevels)).toBe(true);
    expect(isDefaultLevels({ ...defaultLevels, video: "never" })).toBe(false);
  });

  // s-m-download-media (5.4.q, #1055): one choice over the four types.
  it("names the levels with the one chooser, or by type when they are mixed otherwise", () => {
    expect(downloadPresets).toEqual(["automatic", "wifi", "always", "never"]);
    expect(computerPresets).toEqual(["automatic", "always", "never"]);
    expect(presetOf(defaultLevels)).toBe("automatic");
    expect(presetLevels.wifi).toEqual({ image: "wifiOnly", audio: "wifiOnly", video: "wifiOnly", document: "wifiOnly" });
    expect(presetLevels.always).toEqual({
      image: "wifiAndCellular",
      audio: "wifiAndCellular",
      video: "wifiAndCellular",
      document: "wifiAndCellular",
    });
    expect(presetLevels.never).toEqual({ image: "never", audio: "never", video: "never", document: "never" });
    for (const preset of downloadPresets) expect(presetOf(presetLevels[preset])).toBe(preset);
    expect(presetOf({ ...defaultLevels, video: "never" })).toBeNull();
  });
});

describe("storage", () => {
  const usage = (change: Partial<AttachmentStorageUsage> = {}): AttachmentStorageUsage => ({
    mediaBytes: 1000,
    legacyBytes: 200,
    attachmentCount: 3,
    databaseBytes: 5000,
    databaseFreeBytes: 1000,
    migration: "notNeeded",
    migrationBytes: 0,
    cacheBytes: 50,
    draftBytes: 0,
    ...change,
  });

  it("counts attachments still in the database as attachments, not as chat data", () => {
    expect(storageUsage(usage())).toEqual({
      attachmentBytes: 1200,
      attachmentCount: 3,
      chatDataBytes: 3800,
      unusedDatabaseBytes: 1000,
      cacheBytes: 50,
      migration: null,
    });
    expect(storageUsage(usage({ databaseBytes: 100, databaseFreeBytes: 500 })).chatDataBytes).toBe(0);
  });

  it("says what the move of old attachments does, and reads again while it changes", () => {
    expect(migrationNotice("running", 10)).toEqual({ kind: "moving", remainingBytes: 10 });
    expect(migrationNotice("paused", 20)).toEqual({ kind: "paused", neededBytes: 20 });
    expect(migrationNotice("compacting", 0)).toEqual({ kind: "compacting" });
    expect(migrationNotice("complete", 0)).toBeNull();
    expect(usageRefreshDelay({ kind: "moving", remainingBytes: 1 })).toBe(15_000);
    expect(usageRefreshDelay({ kind: "paused", neededBytes: 1 })).toBe(15_000);
    expect(usageRefreshDelay({ kind: "compacting" })).toBe(2_000);
    expect(usageRefreshDelay(null)).toBeNull();
  });

  it("removes from the start of the day the question names", () => {
    const now = new Date(2026, 2, 31, 15, 20);
    expect(cutoffDate("oneWeek", now)).toEqual(new Date(2026, 2, 24));
    expect(cutoffDate("oneMonth", now)).toEqual(new Date(2026, 2, 3));
    expect(cutoffDate("threeMonths", now)).toEqual(new Date(2025, 11, 31));
    expect(cutoffDate("sixMonths", now)).toEqual(new Date(2025, 9, 1));
    expect(cutoffDate("oneYear", now)).toEqual(new Date(2025, 2, 31));
    expect(receivedBefore(new Date(1_000_500))).toBe(1000);
    expect(receivedBefore(new Date(-5000))).toBe(0);
  });

  it("asks only before a shorter time", () => {
    expect(keepNeedsConfirmation("forever", "thirtyDays")).toBe(true);
    expect(keepNeedsConfirmation("oneYear", "sixMonths")).toBe(true);
    expect(keepNeedsConfirmation("thirtyDays", "sixMonths")).toBe(false);
    expect(keepNeedsConfirmation("sixMonths", "forever")).toBe(false);
    expect(keepNeedsConfirmation("oneYear", "oneYear")).toBe(false);
  });

  it("says what a change removed, and a confirmed one that removed nothing", () => {
    expect(keepResult(1, false, t)).toBe("Removed 1 attachment");
    expect(keepResult(3, true, t)).toBe("Removed 3 attachments");
    expect(keepResult(0, true, t)).toBe("No attachments were old enough to remove.");
    expect(keepResult(0, false, t)).toBeNull();
  });

  const attachment = (change: Partial<RetainedAttachmentSummary>): RetainedAttachmentSummary => ({
    groupIdHex: "ab",
    target: { messageIdHex: "m", sourceMessageIdHex: "s", attachmentIndex: 2 },
    byteCount: 1,
    mediaType: "",
    fileName: "",
    receivedAt: 0,
    // As the core tells it.
    kind: kindOf(change.mediaType ?? "", change.fileName ?? ""),
    ...change,
  });

  it("names an attachment by its file, else by its kind", () => {
    expect(attachmentTitle(attachment({ fileName: "Trip.mov", mediaType: "video/mp4" }), t)).toBe("Trip.mov");
    expect(attachmentTitle(attachment({ fileName: " ​ ", mediaType: "image/jpeg" }), t)).toBe("Photo");
    expect(attachmentTitle(attachment({ mediaType: "video/mp4" }), t)).toBe("Video");
    expect(attachmentTitle(attachment({ mediaType: "audio/mp4" }), t)).toBe("Audio");
    expect(attachmentTitle(attachment({ mediaType: "application/zip" }), t)).toBe("Attachment");
    expect(attachmentId(attachment({}))).toBe("ab:m:s:2");
  });

  it("adds pages without repeats, and asks again after an empty page with a cursor", () => {
    const id = (item: string) => item;
    let pages = emptyPages<string, number>();
    expect(hasMore(pages)).toBe(true);
    pages = appendPage(pages, ["a", "b"], 1, id);
    pages = appendPage(pages, ["b", "c"], 2, id);
    pages = appendPage(pages, [], 3, id);
    expect(pages).toEqual({ items: ["a", "b", "c"], cursor: 3, pageCount: 3 });
    expect(hasMore(pages)).toBe(true);
    expect(hasMore(appendPage(pages, [], null, id))).toBe(false);
  });
});

describe("diagnostics", () => {
  const status = (change: Partial<UsageDiagnosticsStatus> = {}): UsageDiagnosticsStatus => ({
    consent: "granted",
    telemetry: "ready",
    productAnalytics: "ready",
    queuedEvents: 0,
    droppedEvents: 0,
    acceptedBatches: 0,
    failedBatches: 0,
    ...change,
  });

  it("names what each exporter does", () => {
    expect(exporterSummary(status({ productAnalytics: "consentRequired", telemetry: "configurationRejected" }), t)).toBe(
      "Usage: Permission needed. Diagnostics: Configuration rejected.",
    );
  });
});

describe("developer tools", () => {
  it("are for one profile", () => {
    const storage = memory();
    setDeveloperMode("a", true, storage);
    expect(developerMode("a", storage)).toBe(true);
    expect(developerMode("b", storage)).toBe(false);
    expect(developerMode(null, storage)).toBe(false);
    setDeveloperMode("a", false, storage);
    expect(developerMode("a", storage)).toBe(false);
  });
});

describe("other servers (m-relays, #1057)", () => {
  it("names a server by its host", () => {
    expect(serverHost("https://blossom.divine.video")).toBe("blossom.divine.video");
    expect(serverHost("https://media.example:8443/upload")).toBe("media.example:8443");
    expect(serverHost("wss://relay.us.whitenoise.chat")).toBe("relay.us.whitenoise.chat");
    expect(serverHost("not a url")).toBe("not a url");
  });

  it("says what a media server is for, in the deployment's order", () => {
    const server = (chatMedia: boolean, groupPictures: boolean, profilePictures: boolean) => ({
      url: "https://m.example",
      chatMedia,
      groupPictures,
      profilePictures,
    });
    expect(mediaUses(server(true, true, true))).toEqual([
      "systemSettings.media-chat-files",
      "systemSettings.media-group-pictures",
      "systemSettings.media-profile-pictures",
    ]);
    expect(mediaUses(server(false, false, true))).toEqual(["systemSettings.media-profile-pictures"]);
    expect(mediaUses(server(false, false, false))).toEqual([]);
  });
});

describe("relays and servers (s-m-relays, #1003)", () => {
  it("names a relay by its host, and keeps any scheme that is not wss", () => {
    expect(relayName("wss://relay.peoples.chat")).toBe("relay.peoples.chat");
    expect(relayName("wss://relay.peoples.chat/")).toBe("relay.peoples.chat");
    expect(relayName("WSS://Relay.Example/inbox")).toBe("Relay.Example/inbox");
    expect(relayName("ws://plain.example")).toBe("ws://plain.example");
    expect(relayName("wss://")).toBe("wss://");
  });

  it("says Connected, Not reachable or Connecting from MDK's liveness, and nothing before a try", () => {
    const row = (url: string, status: RelayLiveness["status"]): RelayLiveness => ({
      url,
      status,
      lastAttemptUnix: null,
      lastError: null,
    });
    const liveness = [
      row("wss://a.example", "connected"),
      row("wss://b.example", "offline"),
      row("wss://c.example", "connecting"),
      row("wss://d.example", "unknown"),
    ];
    expect(relayState("wss://a.example", liveness)).toBe("connected");
    // The list's spelling may differ from the row's.
    expect(relayState(" wss://A.example/ ", liveness)).toBe("connected");
    expect(relayState("wss://b.example", liveness)).toBe("unreachable");
    expect(relayState("wss://c.example", liveness)).toBe("connecting");
    expect(relayState("wss://d.example", liveness)).toBeNull();
    expect(relayState("wss://e.example", liveness)).toBeNull();
  });

  it("has one card for what is missing, and none when both lists are published", () => {
    expect(unpublishedCard([])).toBeNull();
    expect(unpublishedCard(["inbox"])).toBe("inbox");
    expect(unpublishedCard(["nip65"])).toBe("nip65");
    expect(unpublishedCard(["inbox", "nip65"])).toBe("both");
  });

  it("publishes again what a list has, or the recommended relays when it has none", () => {
    expect(republished(["wss://a.example"], ["wss://r.example"])).toEqual(["wss://a.example"]);
    expect(republished([], ["wss://r.example"])).toEqual(["wss://r.example"]);
  });
});
