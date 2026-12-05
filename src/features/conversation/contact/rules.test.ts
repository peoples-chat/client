// SPDX-License-Identifier: AGPL-3.0-only
// The format of a shared person, as White Noise's UserShare.kt sends and reads it.
import { describe, expect, it } from "vitest";
import { npubOf } from "../messages/bech32";
import { contactShareText, sharedContact } from "./rules";

const npub = npubOf("7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e");

describe("a shared contact", () => {
  it("is sent as White Noise sends it: nostr: and the npub, nothing else", () => {
    expect(contactShareText(npub)).toBe(`nostr:${npub}`);
  });

  it("is read back from what is sent", () => {
    expect(sharedContact(contactShareText(npub))).toBe(npub);
  });

  it("is read from a bare npub, with space around it, and in capitals", () => {
    expect(sharedContact(npub)).toBe(npub);
    expect(sharedContact(`\n  nostr:${npub}  \n\n`)).toBe(npub);
    expect(sharedContact(`NOSTR:${npub.toUpperCase()}`)).toBe(npub);
  });

  it("is not read from a message with anything else in it", () => {
    expect(sharedContact(`Ana\nnostr:${npub}`)).toBeNull();
    expect(sharedContact(`This is Ana nostr:${npub}`)).toBeNull();
    expect(sharedContact(`nostr:${npub} ok`)).toBeNull();
    expect(sharedContact("hello")).toBeNull();
    expect(sharedContact("")).toBeNull();
  });

  it("is not read from a reference that is no person or no valid key", () => {
    expect(sharedContact(`nostr:${npub.slice(0, -1)}${npub.endsWith("q") ? "p" : "q"}`)).toBeNull();
    expect(sharedContact("nostr:note1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqvfkxyp")).toBeNull();
    expect(sharedContact("7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e")).toBeNull();
    expect(sharedContact(`https://example.com/${npub}`)).toBeNull();
  });
});
