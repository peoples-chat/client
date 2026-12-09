// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/DirectChatStarterTests.swift and the tests of the recipient rules
import { describe, expect, it } from "vitest";
import type { CommandError, MemberResolutionStatus } from "../../backend/backend";
import { BackendError } from "../../backend/call";
import { fakePeople } from "../../backend/fake";
import { userFacingError } from "../../i18n";
import {
  browseState,
  identifierShape,
  nameToInvite,
  pastedQuery,
  personLines,
  profileName,
  referenceText,
  secondLines,
  shownAddress,
  usableName,
} from "./identity";
import { createdDespite, skippedFailure, startFailure } from "./startChat";

const [, bo] = fakePeople;
if (!bo) throw new Error("the fake knows too few people");
const account = bo.accountIdHex;
const thrown = (error: CommandError) => new BackendError(error);

describe("why a chat could not be started", () => {
  it("invites somebody who has no messaging setup", () => {
    for (const error of [
      { code: "MissingKeyPackage", account, reason: "notFound" },
      { code: "InvalidKeyPackageEvent", details: "stale" },
      { code: "InvalidIdentity", details: "unusable" },
      // 5.2.8 draws an inbox without a usable relay as the same card.
      { code: "MissingMemberInboxRoute", account },
    ] satisfies CommandError[]) {
      expect(startFailure(thrown(error), "Bo")).toEqual({ kind: "invite" });
      expect(startFailure(error, null)).toEqual({ kind: "invite" });
    }
  });

  it("asks somebody with an outdated app to update it", () => {
    const error: CommandError = { code: "MissingKeyPackage", account, reason: "obsoleteOnly" };
    expect(startFailure(thrown(error), "Bo")).toEqual({
      kind: "error",
      message: "Bo needs to update their app before they can be invited.",
    });
    expect(startFailure(thrown(error), null)).toEqual({
      kind: "error",
      message: "This user needs to update their app before they can be invited.",
    });
  });

  it("leaves everything else an error to try again", () => {
    for (const error of [
      { code: "DirectoryLookupIncomplete", account },
      { code: "Publish", details: "secret words" },
    ] as CommandError[]) {
      const failure = startFailure(thrown(error), "Bo");
      expect(failure).toEqual({ kind: "error", message: userFacingError(error) });
      expect(JSON.stringify(failure)).not.toContain("secret");
    }
    expect(startFailure(new Error("boom"), null).kind).toBe("error");
  });

  it("says why a separate chat reached nobody", () => {
    const because = (status: MemberResolutionStatus, name: string | null = "Bo") =>
      skippedFailure([{ accountIdHex: account, status, selectedDeviceCount: 0 }], name);
    expect(because("missingKeyPackage")).toEqual({ kind: "invite" });
    expect(because("invalidKeyPackage")).toEqual({ kind: "invite" });
    for (const status of ["obsoleteKeyPackage", "incompatibleKeyPackage"] as const) {
      expect(because(status)).toEqual({ kind: "error", message: expect.stringContaining("Bo needs to update") });
    }
    expect(because("missingInboxRoute")).toEqual({ kind: "invite" });
    expect(because("incomplete")).toEqual({ kind: "error", message: expect.stringContaining("looking up Bo") });
    expect(because("incomplete")).toEqual({ kind: "error", message: expect.not.stringMatching(/relay/i) });
    expect(because("incomplete", null)).toEqual({ kind: "error", message: expect.stringContaining("this person") });
    expect(skippedFailure([], null).kind).toBe("error");
  });

  it("knows a chat that was made nevertheless", () => {
    expect(createdDespite(thrown({ code: "CreatedGroupProjectionUnavailable", groupIdHex: "aa" }))).toBe("aa");
    expect(createdDespite(thrown({ code: "CreatedGroupMemberReportUnavailable", groupIdHex: "bb" }))).toBe("bb");
    expect(createdDespite(thrown({ code: "DirectoryLookupIncomplete", account }))).toBeNull();
  });
});

describe("how a person is called", () => {
  it("is by a name that can be seen, and not by a key", () => {
    expect(usableName(null, "  ", "​", account, " Bo \n Marsh ")).toBe("Bo Marsh");
    expect(usableName(account.toUpperCase())).toBeNull();
    expect(profileName(null)).toBeNull();
  });

  it("is by the short npub when there is none, which is not shown twice", () => {
    expect(personLines("Bo", bo.npub).title).toBe("Bo");
    expect(personLines("Bo", bo.npub).npub).toMatch(/^npub1.{3}….{6}$/);
    expect(personLines(null, bo.npub)).toEqual({ title: personLines("Bo", bo.npub).npub, npub: null });
  });
});

describe("a row's second line (5.2.6)", () => {
  const inChats = (count: number) => `In ${count} chats`;
  const row = (name: string, address: string | null = null, sharedChats = 0) => ({ name, address, sharedChats });
  const lines = (rows: ReturnType<typeof row>[]) =>
    secondLines(rows, ({ name }) => name, ({ address, sharedChats }) => ({ address, sharedChats }), inChats);

  it("is none while every name is different", () => {
    expect(lines([row("Lars", "lars@x.dk", 2), row("Karen", "k@x.dk", 1)])).toEqual([null, null]);
  });

  it("is the address of two of one name, whatever the case, spaces or composition", () => {
    expect(lines([row("Lars Bak", "lars@bak.dk"), row(" lars bak", "lars@other.dk"), row("Karen")])).toEqual([
      "lars@bak.dk",
      "lars@other.dk",
      null,
    ]);
    expect(lines([row("Zoë", "a@b.dk"), row("Zoë", "c@d.dk")])).toEqual([
      "a@b.dk",
      "c@d.dk",
    ]);
  });

  it("is the number of chats without an address, and nothing without either; never a key", () => {
    expect(lines([row("Lars", null, 2), row("Lars", "_@bak.dk"), row("Lars", "  ", 0)])).toEqual(["In 2 chats", "bak.dk", null]);
  });

  it("is shown as an address only when it is one", () => {
    expect(shownAddress(" lars@bak.dk ")).toBe("lars@bak.dk");
    expect(shownAddress("_@bak.dk")).toBe("bak.dk");
    expect(shownAddress("bak.dk")).toBeNull();
    expect(shownAddress(null)).toBeNull();
  });
});

describe("what was typed", () => {
  it("is told apart from a name before it is looked up", () => {
    for (const text of [bo.npub, bo.npub.toUpperCase(), ` nostr:${bo.npub}`, `marmot://profile/${bo.npub}`, account, "nprofile1x"]) {
      expect(identifierShape(text)).toBe("reference");
    }
    // The app's own web link (#1114), and only with a key after the host.
    expect(identifierShape(` https://on.peoples.chat/${bo.npub}\n`)).toBe("reference");
    expect(referenceText(` https://on.peoples.chat/${bo.npub}\n`)).toBe(bo.npub);
    expect(referenceText(`marmot://profile/${bo.npub}`)).toBe(`marmot://profile/${bo.npub}`);
    for (const text of ["https://on.peoples.chat/", "https://example.com/npub1x", `https://example.com/${bo.npub}`]) {
      expect(identifierShape(text), text).toBeNull();
    }
    expect(identifierShape(" Bo@Example.com ")).toBe("address");
    for (const text of ["", "Bo", "bo@", "@bo", "bo@example", "a@b@c.d", "abc"]) expect(identifierShape(text)).toBeNull();
  });

  it("is a name to invite by only when it is no key, link or address (#401)", () => {
    expect(nameToInvite("  Mikkel ")).toBe("Mikkel");
    expect(nameToInvite("Mikkel Østergaard")).toBe("Mikkel Østergaard");
    expect(nameToInvite("@mikkel")).toBe("@mikkel");
    for (const text of [
      "",
      "  ",
      bo.npub,
      "npub1zzz",
      `nostr:${bo.npub}`,
      bo.accountIdHex,
      "mikkel@example.com",
      "mikkel@example",
      "https://example.com/mikkel",
      "on.peoples.chat/mikkel",
      "www.example.com",
    ]) {
      expect(nameToInvite(text), text).toBeNull();
    }
  });

  it("is pasted when it can be a reference", () => {
    expect(pastedQuery(`  ${bo.npub}\n`)).toBe(bo.npub);
    expect(pastedQuery(" \n")).toBeNull();
    expect(pastedQuery("a".repeat(1024))).not.toBeNull();
    expect(pastedQuery("a".repeat(1025))).toBeNull();
  });
});

describe("what a list of people shows", () => {
  const nothing = { count: 0, loading: false, failed: false, searching: false, blank: true };

  it("is people before anything else, and nothing while a search runs", () => {
    expect(browseState({ count: 1, loading: true, failed: true, searching: true, blank: false })).toBe("people");
    expect(browseState({ ...nothing, loading: true, searching: true })).toBe("loading");
    expect(browseState({ ...nothing, failed: true, searching: true })).toBe("failed");
    expect(browseState({ ...nothing, searching: true, blank: false })).toBe("awaitingSearch");
    expect(browseState({ ...nothing, blank: false })).toBe("noMatches");
    expect(browseState(nothing)).toBe("noPeople");
  });
});
