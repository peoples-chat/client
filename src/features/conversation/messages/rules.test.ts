// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: MessageLinkPolicyTests, MessageLinkCopyTests, UnsupportedEventPresentationTests,
// GroupSystemEventPresentationTests and the rules of MessageBubble.
import { describe, expect, it } from "vitest";
import type { ConversationIdentity, ConversationMessage, LinkHost, LinkTarget, TimelineMessageRecord } from "../../../backend/backend";
import { fakePeople } from "../../../backend/fake";
import { t } from "../../../i18n";
import { npubOf, profileNpub, publicKeyOf } from "./bech32";
import { para, text, tokens } from "./fixtures";
import { confirmationText, copyTitles, linkTargets } from "./links";
import type { Block, BuildContext } from "./markdown";
import {
  agentEvent,
  collapsedLength,
  deletedText,
  deliveryState,
  eventJson,
  isMine,
  loadedIn,
  mediaLabel,
  mentionNames,
  messageKind,
  nameOf,
  needsReader,
  newestOwnMessage,
  quoteOf,
  readsSource,
  showsFooter,
  singleEmoji,
  sourceText,
  systemText,
  unsupportedEvent,
} from "./rules";
import { messageBody } from "./sanitize";

const npub = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
const key = "7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e";
const [self = "", ana = ""] = fakePeople.map((person) => person.accountIdHex);

const empty = tokens();
const row = (change: Partial<TimelineMessageRecord> = {}): TimelineMessageRecord =>
  ({
    clientToken: null, hasReports: false, poll: null, messageIdHex: "01", sourceMessageIdHex: "01", sourceEpoch: "1",
    retentionSeconds: 0, retentionExpiresAt: null, direction: "received", groupIdHex: "0a", sender: ana, plaintext: "",
    body: empty, kind: 9, tags: [], sticker: null, timelineAt: 10, receivedAt: 10, replyToMessageIdHex: null,
    replyPreview: null, thread: null, media: [], groupSystem: null, edit: null, deleted: false, deletionSource: "unknown",
    deletedByMessageIdHex: null, invalidationStatus: null, recipientConfirmed: false, importedFrom: null,
    historyImportProvenance: null, ...change,
  }) as TimelineMessageRecord;

const identity = (accountIdHex: string, displayName: string, hasCachedProfile = true): ConversationIdentity => ({
  accountIdHex,
  displayName,
  avatar: { type: "placeholder", stableSeed: accountIdHex, source: "peerFallback" },
  hasCachedProfile,
  avatarAsset: null,
});
const identities = new Map([[ana, identity(ana, "Ana")], [key, identity(key, "Jeff")]]);

describe("public keys", () => {
  it("are read with their checksum, and written", () => {
    expect(publicKeyOf(npub)).toBe(key);
    expect(publicKeyOf(npub.toUpperCase())).toBe(key);
    expect(npubOf(key)).toBe(npub);
    expect(publicKeyOf(`npub1${"q".repeat(58)}`)).toBeNull();
    expect(publicKeyOf(`note1${"q".repeat(58)}`)).toBeNull();
    expect(publicKeyOf("npub1ü")).toBeNull();
    expect(profileNpub(key.toUpperCase())).toBe(npub);
  });

  it("of an nprofile come without the relays it names", () => {
    const nprofile = "nprofile1qqsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8gpp4mhxue69uhhytnc9e3k7mgpz4mhxue69uhkg6nzv9ejuumpv34kytnrdaksjlyr9p";
    const expected = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
    expect(publicKeyOf(nprofile)).toBe(expected);
    expect(profileNpub(nprofile)).toBe(npubOf(expected));
  });
});

// What a link may be, where it leads and what it is called are the core's: core/crates/rules/src/link_policy.rs.
const leads = (url: string, display = url, action: LinkTarget["action"] = { type: "confirmExternal", host: null, shownUrl: url }): LinkTarget => ({
  url,
  action,
  display,
});

describe("copying the links of a message", () => {
  const paragraph = (...links: (LinkTarget | undefined)[]): Block => ({
    type: "paragraph",
    runs: links.map((link) => ({ text: "x", ...(link && { link }) })),
  });

  it("is of each link that leads somewhere once, wherever it is", () => {
    const profile = leads(`nostr:${npub}`, npub, { type: "openProfile", npub });
    const blocks: Block[] = [
      paragraph(leads("https://a.example/"), undefined, leads("marmot://chat/x", "x", { type: "blocked" }), leads("https://a.example/")),
      { type: "quote", blocks: [paragraph(leads("https://b.example/"))] },
      { type: "list", tight: true, items: [{ marker: { type: "bullet" }, blocks: [paragraph(profile)] }] },
      { type: "code", text: "https://c.example/", language: null },
    ];
    expect(linkTargets(blocks).map(({ url }) => url)).toEqual(["https://a.example/", "https://b.example/", `nostr:${npub}`]);
  });

  it("names the link as the core calls it when there are several, and numbers those that look the same", () => {
    expect(copyTitles([leads("https://a.example/x", "a.example/x")], t)).toEqual(["Copy link"]);
    const several = [leads("https://a.example/", "a.example"), leads("http://a.example/", "a.example"), leads("mailto:a@b.com")];
    expect(copyTitles(several, t)).toEqual(["Copy link: a.example (1)", "Copy link: a.example (2)", "Copy link: mailto:a@b.com"]);
  });
});

describe("what is said before a link opens", () => {
  const said = (host: LinkHost | null, shownUrl = "https://example.com/…/end") =>
    confirmationText(leads("https://example.com/a/long/way/to/the/end", "example.com", { type: "confirmExternal", host, shownUrl }), t);

  it("is the host and the address as the core shows it", () => {
    expect(said({ type: "plain", host: "example.com" })).toEqual({ title: "This link opens example.com:", url: "https://example.com/…/end" });
    expect(said(null, "mailto:a@b.com")).toEqual({ title: "This link opens:", url: "mailto:a@b.com" });
  });

  it("warns of a host in another script, with what the address has when that differs", () => {
    expect(said({ type: "idn", shown: "bücher.example" }).title).toBe("This link opens bücher.example (IDN/punycode):");
    expect(said({ type: "idnRaw", shown: "bücher.example", raw: "xn--bcher-kva.example" }).title).toBe(
      "This link opens bücher.example (IDN/punycode: xn--bcher-kva.example):",
    );
  });

  it("is the address alone of a link that stays in the app", () => {
    const profile = leads(`nostr:${npub}`, npub, { type: "openProfile", npub });
    expect(confirmationText(profile, t)).toEqual({ title: "This link opens:", url: `nostr:${npub}` });
  });
});

describe("what a message is", () => {
  it("is told by its kind", () => {
    expect([9, 1068, 1201, 1202, 1210, 5, 7, 1009, 4242].map((kind) => messageKind(row({ kind })))).toEqual([
      "chat", "poll", "agentActivity", "agentOperation", "groupSystem", "control", "control", "control", "unsupported",
    ]);
  });

  it("is a message of a thread only where MDK says so", () => {
    expect(messageKind(row({ kind: 1111, thread: { rootMessageIdHex: "01", parentMessageIdHex: "01" } }))).toBe("chat");
    expect(messageKind(row({ kind: 1111 }))).toBe("unsupported");
  });

  it("is one's own also from another device", () => {
    expect(isMine(row({ direction: "sent" }), null)).toBe(true);
    expect(isMine(row({ sender: self.toUpperCase() }), self)).toBe(true);
    expect(isMine(row(), self)).toBe(false);
  });
});

describe("the delivery state", () => {
  const own = (change: Partial<TimelineMessageRecord>) => deliveryState(row({ direction: "sent", sender: self, ...change }), self);

  it("is sending until there is a source, and failed only when MDK says so", () => {
    expect(own({ sourceMessageIdHex: null })).toBe("sending");
    expect(own({})).toBe("sent");
    expect(own({ sourceMessageIdHex: null, recipientConfirmed: true })).toBe("sent");
    expect(own({ sourceMessageIdHex: null, invalidationStatus: "local_publish_failed" })).toBe("failed");
  });

  it("is sent for another device's message, and none for others'", () => {
    expect(deliveryState(row({ sender: self, sourceMessageIdHex: null }), self)).toBe("sent");
    expect(deliveryState(row({ sender: self, invalidationStatus: "x" }), self)).toBe("received");
    expect(deliveryState(row(), self)).toBe("received");
  });

  it("is shown at the end of a run, and where there is something to say", () => {
    const inside = { startsCluster: false, endsCluster: false };
    const shows = (change: Partial<TimelineMessageRecord>, state: "sent" | "sending" | "failed" = "sent") =>
      showsFooter(row(change), state, inside);
    expect(showsFooter(row(), "sent", { ...inside, endsCluster: true })).toBe(true);
    expect(shows({})).toBe(false);
    expect(shows({ deleted: true })).toBe(true);
    expect(shows({ hasReports: true })).toBe(true);
    expect(shows({ edit: { editCount: 1, latestEditMessageIdHex: "02", editedAt: 1 } })).toBe(true);
    expect(shows({}, "sending")).toBe(true);
    expect(shows({}, "failed")).toBe(true);
  });
});

describe("the user's newest message (U10)", () => {
  const message = (messageIdHex: string, change: Partial<TimelineMessageRecord> = {}) => ({
    timeline: row({ messageIdHex, ...change }),
  });
  const mine = { direction: "sent", sender: self } as const;

  it("is the last text or poll of theirs, also after others' messages and lines of the group", () => {
    const shown = [
      message("01", mine),
      message("02", { ...mine, kind: 1068 }),
      message("03"),
      message("04", { ...mine, kind: 1210 }),
      message("05", { ...mine, kind: 7 }),
    ];
    expect(newestOwnMessage(shown, self, false)).toBe("02");
  });

  it("is one from another device of the account, and never a deleted one", () => {
    expect(newestOwnMessage([message("01", mine), message("02", { sender: self })], self, false)).toBe("02");
    expect(newestOwnMessage([message("01", mine), message("02", { ...mine, deleted: true })], self, false)).toBe("01");
  });

  it("is none while newer messages are to load, or without one of theirs", () => {
    expect(newestOwnMessage([message("01", mine)], self, true)).toBeNull();
    expect(newestOwnMessage([message("01")], self, false)).toBeNull();
    expect(newestOwnMessage([], self, false)).toBeNull();
  });
});

describe("names", () => {
  it("are never a key", () => {
    expect(nameOf(ana, identities, t)).toBe("Ana");
    expect(nameOf("ff".repeat(32), identities, t)).toBe("Unknown user");
    expect(nameOf(ana, new Map([[ana, identity(ana, ana)]]), t)).toBe("Unknown user");
  });

  it("of those mentioned are known ones", () => {
    const named = mentionNames(identities);
    expect(named({ hrp: "npub", bech32: npub })).toBe("Jeff");
    expect(named({ hrp: "note", bech32: "note1x" })).toBeNull();
    expect(mentionNames(new Map([[key, identity(key, "npub10el", false)]]))({ hrp: "npub", bech32: npub })).toBeNull();
    expect(sourceText(`hi @${npub}, @${npub}x`, named)).toBe(`hi @Jeff, @${npub}x`);
  });
});

describe("a change of the group", () => {
  const said = (change: object, provenance: "authenticatedGroupState" | "memberAuthored" = "authenticatedGroupState") =>
    systemText(
      {
        timeline: row({
          kind: 1210,
          sender: self,
          groupSystem: {
            provenance, actorDisplayName: null, subjectDisplayName: null, systemType: "member_added", text: "",
            actorAccountIdHex: null, subjectAccountIdHex: ana, name: null, oldName: null, oldRetentionSeconds: null,
            newRetentionSeconds: null, ...change,
          },
        }),
      } as ConversationMessage,
      identities,
      { ownAccountIdHex: self, locale: "en", t },
    );

  it("names those the window knows, and says you", () => {
    expect(said({})).toBe("You added Ana");
    expect(said({ actorAccountIdHex: ana, subjectAccountIdHex: self })).toBe("Ana added you");
    expect(said({ subjectDisplayName: "Ann" })).toBe("You added Ann");
    expect(said({ systemType: "disappearing_timer_changed", newRetentionSeconds: 604_800 })).toBe(
      "You set disappearing messages to 7 days",
    );
    expect(said({ systemType: "something_else" })).toBe("Something else");
  });

  it("is nothing when only a member claims it", () => {
    expect(said({}, "memberAuthored")).toBeNull();
  });
});

describe("what an agent does", () => {
  const event = (payload: unknown, kind = 1201) => agentEvent({ kind, plaintext: JSON.stringify(payload) }, t);

  it("is its text and status", () => {
    expect(event({ text: "Looking", status: "thinking" })).toMatchObject({ text: "Looking", status: "Thinking", statusInIcon: true });
    expect(event({ preview: "Ready", status: "done" })).toMatchObject({ text: "Ready", status: "Done", icon: "tick" });
    expect(event({ text: "Hm", status: "waiting_for_you" })).toMatchObject({ status: "Waiting For You", statusInIcon: false });
    expect(event({ text: "Ran", name: "read_file", event_type: "tool_call" }, 1202)).toMatchObject({ status: "read file", icon: "sliders" });
  });

  it("is nothing without text, or when it is no JSON", () => {
    expect(event({ status: "done" })).toBeNull();
    expect(agentEvent({ kind: 1201, plaintext: "text" }, t)).toBeNull();
    expect(event({ text: "x".repeat(70_000) })).toBeNull();
  });
});

describe("an event of another app", () => {
  const tags = [["subject", " A\u{202e}  title "], ["alt", "What it is"], ["x", 'q"']].map((values) => ({ values }));

  it("has its title and description", () => {
    expect(unsupportedEvent({ kind: 4242, tags })).toEqual({ kind: 4242, title: "A title", summary: "What it is" });
    expect(unsupportedEvent({ kind: 4242, tags: [{ values: ["title", "T"] }] }).title).toBe("T");
    expect(unsupportedEvent({ kind: 1, tags: [] })).toEqual({ kind: 1, title: null, summary: null });
  });

  it("is written as Nostr does", () => {
    const json = eventJson(row({ kind: 4242, tags, plaintext: "a\n/b" }));
    expect(json).toContain('    ["x", "q\\""]\n  ]');
    expect(JSON.parse(json)).toEqual({ id: "01", pubkey: ana, created_at: 10, kind: 4242, tags: tags.map((tag) => tag.values), content: "a\n/b" });
    expect(eventJson(row())).toContain('"tags": []');
  });
});

describe("a quote", () => {
  const context: BuildContext = { now: 0, locale: "en", mentionName: () => null, imageLabel: "Image" };
  const preview = (change: object) => ({
    messageIdHex: "02", replyToMessageIdHex: null, sender: ana, plaintext: "", body: empty, kind: 9, sticker: null,
    media: [], deleted: false, deletionSource: "unknown" as const, invalidationStatus: null, thread: null, ...change,
  });
  const quote = (change: object) =>
    quoteOf(row({ replyToMessageIdHex: "02", replyPreview: preview(change) }), identities, context, t)?.text;

  it("is the first line of what it says", () => {
    expect(quote({ plaintext: "\n\none\ntwo" })).toBe("one");
    expect(quote({ plaintext: "**bold**", body: tokens(para(text("bold", { bold: true }))) })).toBe("bold");
    expect(quote({ kind: 1068, plaintext: "Tea?" })).toBe("Poll: Tea?");
    expect(quote({ kind: 4242, plaintext: "{}" })).toBe("Unsupported event");
    expect(quote({ sticker: { packCoordinate: "", shortcode: "", plaintextSha256: "" } })).toBe("Sticker");
  });

  it("says when its poll cannot be displayed, as the loaded message tells", () => {
    const poll = { question: "Tea?" } as TimelineMessageRecord["poll"];
    const said = (change: object, target: Partial<TimelineMessageRecord>) => {
      const loaded = loadedIn([{ timeline: row({ messageIdHex: "02", ...target }) } as ConversationMessage]);
      const answer = row({ replyToMessageIdHex: "02", replyPreview: preview({ kind: 1068, plaintext: "Tea?", ...change }) });
      return quoteOf(answer, identities, context, t, loaded)?.text;
    };
    expect(said({}, { kind: 1068 })).toBe("This poll can’t be displayed.");
    expect(said({}, { kind: 1068, poll })).toBe("Poll: Tea?");
    expect(said({}, { messageIdHex: "03", kind: 1068 })).toBe("Poll: Tea?");
    expect(said({ deleted: true }, { kind: 1068 })).toBe("This message was deleted");
  });

  it("shows nothing of a message that is gone", () => {
    expect(quote({ plaintext: "secret", deleted: true })).toBe("This message was deleted");
    expect(quote({ plaintext: "secret", deleted: true, deletionSource: "admin" })).toBe("This message was deleted by an admin.");
    expect(quoteOf(row({ replyToMessageIdHex: "02" }), identities, context, t)).toEqual({
      name: "Message", text: "Message unavailable", poll: false,
    });
    expect(quoteOf(row(), identities, context, t)).toBeNull();
  });

  it("names attachments", () => {
    const file = (fileName: string) => ({ type: "accepted" as const, attachmentIndex: 0, reference: { fileName } });
    expect(mediaLabel([file("a.pdf")] as never, t)).toBe("📎 a.pdf");
    expect(mediaLabel([file("a"), file("b")] as never, t)).toBe("📎 2 attachments");
    expect(mediaLabel([], t)).toBe("");
  });
});

describe("the body", () => {
  it("says who deleted it", () => {
    expect(deletedText(row({ deletionSource: "admin" }), false, t)).toBe("This message was deleted by an admin.");
    expect(deletedText(row({ deletionSource: "author" }), true, t)).toBe("You deleted this message.");
    expect(deletedText(row({ deletionSource: "author" }), false, t)).toBe("This message was deleted.");
  });

  it("is one emoji, or text", () => {
    for (const emoji of ["🔥", " 👍\n", "1\u{fe0f}\u{20e3}", "👨‍👩‍👧", "🇩🇰"]) expect(singleEmoji(emoji)).toBe(emoji.trim());
    for (const other of ["🔥🔥", "a", "1", "", "ok 👍", "©"]) expect(singleEmoji(other)).toBeNull();
  });

  it("is folded after 900 characters or 12 lines", () => {
    expect(collapsedLength("a".repeat(900))).toBeNull();
    expect(collapsedLength("a".repeat(901))).toBe(900);
    expect(collapsedLength("a\n".repeat(11))).toBeNull();
    expect(collapsedLength("a\n".repeat(12))).toBe(23);
  });

  it("is read on its own when it is very long", () => {
    expect(needsReader("a".repeat(8000))).toBe(false);
    expect(needsReader("a".repeat(8001))).toBe(true);
    expect(needsReader("\r\n".repeat(513))).toBe(true);
    expect(needsReader("\n".repeat(512))).toBe(false);
    expect(readsSource("a", true, true)).toBe(true);
    expect(readsSource("a".repeat(9000), true, false)).toBe(false);
    expect(readsSource("a".repeat(9000), false, false)).toBe(true);
  });

  it("has no more than one blank line in a row, and no more than 8000 characters", () => {
    expect(messageBody(" a\r\n\r\n\r\n\r\nb\u{202e} ")).toBe("a\n\nb");
    expect(messageBody("x".repeat(9000))).toHaveLength(8000);
  });
});
