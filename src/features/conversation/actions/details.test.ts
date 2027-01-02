// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/MessageDetailsSheetsTests.swift has none of these rows;
// what is checked follows whitenoise-ios/whitenoise-ios/Conversation/MessageDetailsSheets.swift and #1081.
// The message info's rows (#1081): a relay message, a radio message (alone, and with its relay copy) and an own message.
import { describe, expect, it } from "vitest";
import type { MessageRadio, TimelineMessageRecord } from "../../../backend/backend";
import { fakePeople } from "../../../backend/fake";
import { asViewed, type UnviewedRow } from "../../../backend/fake/content";
import { t } from "../../../i18n";
import { type MessageDetails, messageDetails } from "./details";

const [self, ana] = fakePeople.map(({ accountIdHex }) => accountIdHex) as [string, string];
const at = Date.UTC(2026, 11, 4, 21, 40) / 1000;

function record(change: Partial<TimelineMessageRecord> = {}): TimelineMessageRecord {
  const row: UnviewedRow = {
    clientToken: null,
    hasReports: false,
    poll: null,
    messageIdHex: "11".repeat(32),
    sourceMessageIdHex: "11".repeat(32),
    sourceEpoch: null,
    retentionSeconds: null,
    retentionExpiresAt: null,
    direction: "received",
    groupIdHex: "ab".repeat(16),
    sender: ana,
    plaintext: "hello",
    body: { blocks: [], truncated: false, parsed: false, links: [], previewLinks: [], previewReference: null },
    kind: 9,
    tags: [],
    sticker: null,
    timelineAt: at,
    receivedAt: at + 30,
    replyToMessageIdHex: null,
    replyPreview: null,
    thread: null,
    media: [],
    groupSystem: null,
    edit: null,
    deleted: false,
    deletionSource: "unknown",
    deletedByMessageIdHex: null,
    invalidationStatus: null,
    recipientConfirmed: false,
    importedFrom: null,
    historyImportProvenance: null,
    ...change,
  };
  return asViewed(row, self);
}

const received = (change: Partial<MessageRadio> = {}): MessageRadio => ({
  messageIdHex: "11".repeat(32),
  outgoing: false,
  sentAtMs: at * 1000,
  confirmation: null,
  confirmedAtMs: null,
  receivedAtMs: (at + 12) * 1000,
  hops: 2,
  snrQuarterDb: 38,
  ...change,
});

const sentByRadio = (change: Partial<MessageRadio> = {}): MessageRadio => ({
  messageIdHex: "11".repeat(32),
  outgoing: true,
  sentAtMs: at * 1000,
  confirmation: "confirmed",
  confirmedAtMs: (at + 4) * 1000,
  receivedAtMs: null,
  hops: null,
  snrQuarterDb: null,
  ...change,
});

const rows = (facts: MessageDetails["delivery"]) => facts.map(({ id, label, value }) => [id, label, value]);
const details = (timeline: TimelineMessageRecord, radio: MessageRadio | null = null) =>
  messageDetails({ timeline, radio }, "en-GB", t);
const time = (seconds: number) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "medium" }).format(seconds * 1000);

describe("messageDetails", () => {
  it("a relay message: sent by the sender's clock, received by this device's, and no route", () => {
    const { delivery, route } = details(record());
    expect(rows(delivery)).toEqual([
      ["info-sent", "Sent", time(at)],
      ["info-received", "Received", time(at + 30)],
    ]);
    expect(route).toEqual([]);
  });

  it("a radio message MDK doesn't have yet: received by radio alone, with its hops and signal", () => {
    const { delivery, route } = details(record({ sourceMessageIdHex: null, receivedAt: at + 12 }), received());
    expect(rows(delivery)).toEqual([
      ["info-sent", "Sent", time(at)],
      ["info-received-radio", "Received by radio", time(at + 12)],
    ]);
    expect(rows(route)).toEqual([
      ["info-hops", "Hops", "2 hops"],
      ["info-snr", "Signal, last hop", "SNR 9.5 dB"],
    ]);
  });

  it("a message that came both ways: each with its own time", () => {
    const { delivery } = details(record(), received());
    expect(rows(delivery)).toEqual([
      ["info-sent", "Sent", time(at)],
      ["info-received", "Received by server", time(at + 30)],
      ["info-received-radio", "Received by radio", time(at + 12)],
    ]);
  });

  it("what the radio didn't tell is left out, and 0 hops is direct", () => {
    expect(rows(details(record(), received({ hops: null, snrQuarterDb: null })).route)).toEqual([]);
    expect(rows(details(record(), received({ hops: 0, snrQuarterDb: -22 })).route)).toEqual([
      ["info-hops", "Hops", "Direct"],
      ["info-snr", "Signal, last hop", "SNR -5.5 dB"],
    ]);
    expect(rows(details(record(), received({ hops: 1, snrQuarterDb: null })).route)).toEqual([["info-hops", "Hops", "1 hop"]]);
  });

  it("an own message: what the relays did, as its mark says, without a time the app doesn't keep", () => {
    const own = (change: Partial<TimelineMessageRecord>) => record({ direction: "sent", sender: self, ...change });
    expect(rows(details(own({})).delivery)).toEqual([
      ["info-sent", "Sent", time(at)],
      ["info-relays", "Servers", "Sent"],
      ["info-received", "Received", time(at + 30)],
    ]);
    expect(rows(details(own({ sourceMessageIdHex: null })).delivery)[1]).toEqual(["info-relays", "Servers", "Sending…"]);
    expect(rows(details(own({ invalidationStatus: "local_publish_failed" })).delivery)[1]).toEqual([
      "info-relays",
      "Servers",
      "Not delivered",
    ]);
  });

  it("an own message sent by radio: confirmed by the other radio, with when, or not yet, or not", () => {
    const own = record({ direction: "sent", sender: self, sourceMessageIdHex: null });
    expect(rows(details(own, sentByRadio()).delivery)).toEqual([
      ["info-sent", "Sent", time(at)],
      ["info-relays", "Servers", "Sending…"],
      ["info-radio", "Confirmed by radio", time(at + 4)],
      ["info-received", "Received", time(at + 30)],
    ]);
    expect(rows(details(own, sentByRadio({ confirmation: "awaiting", confirmedAtMs: null })).delivery)[2]).toEqual([
      "info-radio",
      "By radio",
      "Waiting for the other radio",
    ]);
    expect(rows(details(own, sentByRadio({ confirmation: "timedOut", confirmedAtMs: null })).delivery)[2]).toEqual([
      "info-radio",
      "By radio",
      "Not confirmed",
    ]);
    // Confirmed before the app kept when: no time is made up.
    expect(rows(details(own, sentByRadio({ confirmedAtMs: null })).delivery)[2]).toEqual([
      "info-radio",
      "Confirmed by radio",
      null,
    ]);
    expect(details(own, sentByRadio()).route).toEqual([]);
  });

  it("nothing unknown is shown: no times of 0", () => {
    expect(rows(details(record({ timelineAt: 0, receivedAt: 0 }), received({ receivedAtMs: null })).delivery)).toEqual([]);
  });
});
