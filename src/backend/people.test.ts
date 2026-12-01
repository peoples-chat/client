// SPDX-License-Identifier: AGPL-3.0-only
// The people area: the fake, which answers as src-tauri/src/people/ does, and the helpers for lists and pictures.
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { AvatarAsset, RecipientResolution, UserSearchResult, UserSearchState } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, type FakeBackend, fail, fakePeople } from "./fake";
import {
  avatarSrc,
  browse,
  foundCandidate,
  knownCandidate,
  mergeCandidates,
  profilePictureSrc,
  type RecipientCandidate,
  resultContext,
} from "./people";
import { followSubscription } from "./subscription";
import { createTauriBackend } from "./tauri";

const [ava, bo, cleo, dani, eli] = fakePeople;
if (!ava || !bo || !cleo || !dani || !eli) throw new Error("the fake knows too few people");

afterEach(() => vi.unstubAllGlobals());

async function active(): Promise<{ backend: FakeBackend; scopeId: string }> {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(ava?.accountIdHex ?? ""));
  return { backend, scopeId };
}

const ids = (rows: { accountIdHex: string }[]) => rows.map((row) => row.accountIdHex);

describe("recipients", () => {
  const { commands } = createFakeBackend();
  const resolve = (text: string) => unwrap(commands.resolveRecipient(text));

  it("are resolved from a reference or an address", async () => {
    expect(await resolve(`nostr:${bo.npub}`)).toEqual({ type: "resolved", member: bo, queriedNip05: null });
    expect(await resolve(" Bo@Example.com ")).toEqual({
      type: "resolved",
      member: bo,
      queriedNip05: "bo@example.com",
    });
    expect(await resolve("nobody@example.com")).toEqual({ type: "noProfile" });
    expect(await resolve("Bo")).toEqual({ type: "none" });
    expectTypeOf<RecipientResolution["type"]>().toEqualTypeOf<"none" | "resolved" | "noProfile" | "failed" | "invalid">();
  });

  it("are verified when the address is theirs", async () => {
    const verify = (address: string, person: string) => unwrap(commands.verifyNip05(address, person));
    expect(await verify("Bo@example.com", bo.npub)).toBe("verified");
    expect(await verify("bo@example.com", cleo.accountIdHex)).toBe("mismatch");
    expect(await verify("not an address", bo.npub)).toBe("mismatch");
    expect(await commands.verifyNip05("bo@example.com", "nobody")).toMatchObject(
      fail({ code: "InvalidIdentity", details: "invalid Nostr public key" }),
    );
  });
});

describe("a search for people", () => {
  async function search(query: string) {
    const { backend, scopeId } = await active();
    const states: UserSearchState[] = [];
    let subId = "";
    const stop = followSubscription<UserSearchState>(
      backend,
      (channel) => backend.commands.openUserSearch(scopeId, query, channel),
      {
        onSnapshot: (state, id) => {
          subId = id;
          states.push(state);
        },
        onUpdate: (state) => states.push(state),
      },
    );
    await vi.waitFor(() => expect(states.at(-1)?.isSearching).toBe(false));
    return { backend, states, stop, subId: () => subId, last: () => states.at(-1)?.results ?? [] };
  }

  it("begins empty, shows what it finds and stays open when it is over", async () => {
    const { backend, states, stop, last } = await search("a");
    expect(states[0]).toEqual({ results: [], isSearching: true, isIncomplete: false, didFail: false });
    // Not the searcher, and nobody without a profile that matches.
    expect(ids(last())).not.toContain(ava.accountIdHex);
    expect(ids(last())).toContain(dani.accountIdHex);
    expect(backend.openSubscriptions()).toHaveLength(1);
    expect(backend.calls("openUserSearch")).toHaveLength(1);
    stop();
    await vi.waitFor(() => expect(backend.openSubscriptions()).toHaveLength(0));
  });

  it("moves somebody the user followed", async () => {
    const { backend, subId, last } = await search("example.com");
    expect(ids(last())).toEqual([bo.accountIdHex, cleo.accountIdHex, dani.accountIdHex]);
    await backend.commands.setUserSearchFollowStatus(subId(), dani.accountIdHex, true);
    expect(ids(last())).toEqual([dani.accountIdHex, bo.accountIdHex, cleo.accountIdHex]);
    expect(last()[0]?.isFollowedBySearcher).toBe(true);
  });

  it("is refused in a scope that is closed, and for a private key", async () => {
    const { backend, scopeId } = await active();
    const channel = backend.channel(() => {});
    const open = (query: string) => backend.commands.openUserSearch(scopeId, query, channel);
    for (const key of ["nsec1abc", " NSEC1ABC ", "nostr:nsec1abc", " Nostr: nsec1abc"]) {
      const refused = { status: "error", error: { code: "InvalidIdentity" } };
      expect(await open(key), key).toMatchObject(refused);
      expect(await backend.commands.searchCachedUsers(scopeId, key, 5), key).toMatchObject(refused);
    }
    expect(await open("nostr:bo")).toMatchObject({ status: "ok" });
    await backend.commands.deactivateAccountScope();
    expect(await open("bo")).toEqual({ status: "error", error: { code: "scopeClosed" } });
  });

  it("finds people in the caches up to a limit", async () => {
    const { backend, scopeId } = await active();
    const found = (limit: number) => unwrap(backend.commands.searchCachedUsers(scopeId, "example", limit));
    expect(await found(2)).toHaveLength(2);
    expect(await found(0)).toEqual([]);
  });
});

describe("the directory", () => {
  it("lists the people of the chats, the latest first", async () => {
    const { backend, scopeId } = await active();
    const known = await unwrap(backend.commands.knownPeople(scopeId));
    expect(ids(known)).toEqual([bo.accountIdHex, cleo.accountIdHex, dani.accountIdHex]);
    expect(known[0]).toMatchObject({ displayName: "Bo Marsh", pictureUrl: "https://pictures.example/bo.png" });
    expect(known[0]?.directChatGroupIdHex).not.toBeNull();
    expect(known[2]?.directChatGroupIdHex).toBeNull();
  });

  it("tells shared chats, groups to add to and chats of two apart", async () => {
    const { backend, scopeId } = await active();
    const groups = (person: string) => unwrap(backend.commands.groupsWithPerson(scopeId, person));
    const withBo = await groups(bo.npub);
    expect(withBo.conversations.map((chat) => chat.groupIdHex)).toEqual([withBo.directChatGroupIdHex]);
    expect(withBo.shared.filter((group) => group.isDirectMessage)).toHaveLength(1);
    expect(withBo.addable).toEqual([]);
    const withEli = await groups(eli.accountIdHex);
    expect(withEli.shared).toEqual([]);
    expect(withEli.addable.length).toBeGreaterThan(0);
    expect(await groups(ava.npub)).toEqual({ shared: [], addable: [], conversations: [], directChatGroupIdHex: null });
  });

  it("gives one row for each identity asked for, and at most 100", async () => {
    const { commands } = createFakeBackend();
    const rows = await unwrap(commands.cachedIdentities([bo.npub, "nobody", eli.accountIdHex]));
    expect(rows.map((row) => row.requestedId)).toEqual([bo.npub, "nobody", eli.accountIdHex]);
    expect(rows.map((row) => row.accountIdHex)).toEqual([bo.accountIdHex, null, eli.accountIdHex]);
    expect(rows[0]?.resolvedName).toBe("Bo Marsh");
    expect(rows[2]?.profile).toBeNull();
    expect(await commands.cachedIdentities(Array(101).fill(bo.npub))).toEqual(
      fail({ code: "InvalidCachedIdentityPage", maxAccounts: 100 }),
    );
  });
});

describe("profiles", () => {
  it("are read, published and read again", async () => {
    const { commands } = createFakeBackend();
    const profile = await unwrap(commands.personProfile(bo.npub));
    expect(profile).toMatchObject({ displayName: "Bo Marsh", npub: bo.npub, pseudonym: expect.any(String) });
    expect((await unwrap(commands.personProfile(eli.npub))).profile).toBeNull();

    const picture = await unwrap(commands.uploadProfileImage(bo.accountIdHex, "AAAA", "image/jpeg"));
    const published = await unwrap(commands.publishUserProfile(bo.accountIdHex, { displayName: "Bo", picture }));
    expect(published).toMatchObject({ displayName: "Bo", name: null, nip05: null });
    const again = await unwrap(commands.refreshProfile(bo.npub));
    expect(again).toMatchObject({ displayName: "Bo", pictureUrl: picture });
    expect(await unwrap(commands.personProfile("nobody")).catch((error) => error.message)).toBe("InvalidIdentity");
    expect(await commands.randomProfilePseudonym()).not.toBe("");
  });

  it("are published by accounts of this device only, with a picture that can be read", async () => {
    const { commands } = createFakeBackend();
    expect(await commands.publishUserProfile("nobody", {})).toEqual(fail({ code: "UnknownAccount", accountRef: "nobody" }));
    expect(await commands.uploadProfileImage(bo.accountIdHex, "no!", "image/png")).toMatchObject({
      error: { code: "InvalidMediaReference" },
    });
  });

  it("are not read while the runtime is closed", async () => {
    const { backend, scopeId } = await active();
    backend.setRuntimePhase("suspended");
    const closed = { status: "error", error: { code: "runtimeUnavailable" } };
    expect(await backend.commands.personProfile(bo.npub)).toEqual(closed);
    expect(await backend.commands.knownPeople(scopeId)).toEqual(closed);
    // What the user asked for brings it back.
    expect(await backend.commands.followUser(scopeId, bo.npub)).toMatchObject({ status: "ok" });
  });
});

describe("follows", () => {
  it("answer with everybody who is followed afterwards", async () => {
    const { backend, scopeId } = await active();
    const { commands } = backend;
    expect(await unwrap(commands.isFollowing(scopeId, bo.npub))).toBe(false);
    expect(await unwrap(commands.followUser(scopeId, bo.npub))).toEqual([bo.accountIdHex]);
    expect(await unwrap(commands.isFollowing(scopeId, bo.accountIdHex))).toBe(true);
    const both = await unwrap(commands.followUser(scopeId, cleo.npub));
    expect(both).toEqual([bo.accountIdHex, cleo.accountIdHex].sort());
    expect(await unwrap(commands.unfollowUser(scopeId, bo.npub))).toEqual([cleo.accountIdHex]);
    expect(await unwrap(commands.accountFollows(scopeId))).toEqual([cleo.accountIdHex]);
    backend.fail("followUser", { code: "FollowListUnavailable" });
    expect(await commands.followUser(scopeId, bo.npub)).toEqual(fail({ code: "FollowListUnavailable" }));
  });

  it("belong to one account", async () => {
    const { backend, scopeId } = await active();
    await backend.commands.followUser(scopeId, bo.npub);
    const other = await unwrap(backend.commands.activateAccountScope(cleo.accountIdHex));
    expect(await unwrap(backend.commands.accountFollows(other.scopeId))).toEqual([]);
    expect(await backend.commands.accountFollows(scopeId)).toMatchObject({ error: { code: "scopeClosed" } });
  });

  it("are checked for who can be invited, page by page", async () => {
    const { backend, scopeId } = await active();
    const { commands } = backend;
    await commands.followUser(scopeId, bo.npub);
    await commands.followUser(scopeId, cleo.npub);
    expect((await unwrap(commands.followAvailabilityStatus(scopeId))).phase).toBe("idle");
    expect(await unwrap(commands.refreshFollowAvailability(scopeId))).toMatchObject({ phase: "complete", ready: 2 });
    expect((await unwrap(commands.refreshFollowAvailability(scopeId))).phase).toBe("throttled");
    const first = await unwrap(commands.followAvailabilityPage(scopeId, null, 1));
    expect(first.rows).toMatchObject([{ state: "ready", source: "network" }]);
    const second = await unwrap(commands.followAvailabilityPage(scopeId, first.nextCursor, 1));
    expect(ids([...first.rows, ...second.rows])).toEqual([bo.accountIdHex, cleo.accountIdHex].sort());
    expect(second.nextCursor).toBeNull();
    expect(await unwrap(commands.cancelFollowAvailability(scopeId, "1"))).toBe(false);
  });
});

describe("pictures", () => {
  const asset: AvatarAsset = {
    target: "t",
    reference: "a/b c",
    availability: "ready",
    acquisition: null,
    contentRevision: "3",
    byteCount: 1,
  };

  it("are asked for 16 at a time", async () => {
    const { backend, scopeId } = await active();
    const assets = await unwrap(backend.commands.requestAvatarAssets(scopeId, ["a", "b"]));
    expect(assets.map((row) => row.target)).toEqual(["a", "b"]);
    expect(await backend.commands.requestAvatarAssets(scopeId, Array(17).fill("a"))).toMatchObject({
      error: { code: "InvalidMediaReference" },
    });
    expect(await unwrap(backend.commands.clearAvatarCache(scopeId))).toBeNull();
  });

  it("have an address only while there are bytes", () => {
    const backend = createFakeBackend();
    expect(avatarSrc(backend, "1", asset)).toMatch(/^data:image\/svg/);
    expect(avatarSrc(backend, "1", { ...asset, availability: "stale" })).not.toBeNull();
    for (const availability of ["missing", "invalidated"] as const) {
      expect(avatarSrc(backend, "1", { ...asset, availability })).toBeNull();
    }
    expect(avatarSrc(backend, "1", { ...asset, reference: null })).toBeNull();
    expect(avatarSrc(backend, "1", null)).toBeNull();
    expect(profilePictureSrc(backend, "1", null)).toBeNull();
  });

  it("are Rust's inside the app, with the path in one piece", () => {
    const paths: string[] = [];
    vi.stubGlobal("__TAURI_INTERNALS__", {
      convertFileSrc: (path: string, scheme: string) => {
        paths.push(`${scheme} ${path}`);
        return `${scheme}://localhost/${encodeURIComponent(path)}`;
      },
    });
    const backend = createTauriBackend();
    expect(avatarSrc(backend, "7", asset)).toBe("avatar://localhost/7%2Fasset%2F3%2Fa%2Fb%20c");
    profilePictureSrc(backend, "7", "https://cdn.example/a.png?x=1");
    expect(paths).toEqual(["avatar 7/asset/3/a/b c", "avatar 7/picture/https://cdn.example/a.png?x=1"]);
  });
});

describe("a list of people", () => {
  const person = (accountIdHex: string, change: Partial<RecipientCandidate> = {}): RecipientCandidate => ({
    accountIdHex,
    npub: `npub1${accountIdHex}`,
    lastActivityAt: 0,
    directChatGroupIdHex: null,
    sharedChatCount: 0,
    profile: null,
    pictureUrl: null,
    searchRadius: null,
    isFollowedBySearcher: false,
    ...change,
  });
  const names: Record<string, { displayName?: string; nickname?: string; nip05?: string }> = {
    aaaa1: { displayName: "Zoë Bo" },
    bbbb2: { displayName: "Bodil" },
    cccc3: { displayName: "Carl", nickname: "bo-bo" },
    dddd4: { nip05: "someone@bo.example" },
    eeee5: { displayName: "Eve" },
  };
  const all = Object.keys(names).map((id) => person(id));
  const found = (query: string, excluded: string[] = []) =>
    ids(browse(all, query, ({ accountIdHex }) => names[accountIdHex] ?? {}, excluded));

  it("shows names that start with the query, then those that contain it, then identities", () => {
    expect(found("bo")).toEqual(["bbbb2", "cccc3", "aaaa1", "dddd4"]);
    expect(found("  BÖ ")).toEqual(["bbbb2", "cccc3", "aaaa1", "dddd4"]);
    expect(found("zoe")).toEqual(["aaaa1"]);
    expect(found("nobody")).toEqual([]);
  });

  it("finds keys from four characters on", () => {
    expect(found("eeee")).toEqual(["eeee5"]);
    expect(found("npub1e")).toEqual(["eeee5"]);
    expect(found("eee")).toEqual([]);
  });

  it("shows everybody once without a query, but those left out", () => {
    expect(found(" ", [" AAAA1 "])).toEqual(["bbbb2", "cccc3", "dddd4", "eeee5"]);
    expect(ids(browse([person("a"), person("A")], "", () => ({})))).toEqual(["a"]);
  });

  it("puts those followed first and keeps the chats of somebody a search found too", () => {
    const profile = { name: "Bo", displayName: null, about: null, picture: null, banner: null, nip05: null, lud16: null };
    const known = [person("a", { sharedChatCount: 2, directChatGroupIdHex: "d" }), person("b")];
    const results = [
      person("C", { searchRadius: 2 }),
      person("A", { searchRadius: 1, isFollowedBySearcher: true, profile }),
      person("a", { searchRadius: 9 }),
      person("d", { searchRadius: 2, isFollowedBySearcher: true }),
      person("me"),
    ];
    const merged = mergeCandidates(known, results, ["ME"]);
    expect(ids(merged)).toEqual(["a", "d", "b", "C"]);
    expect(merged[0]).toMatchObject({ sharedChatCount: 2, directChatGroupIdHex: "d", searchRadius: 1, profile });
  });

  it("says where somebody comes from while there is a query", () => {
    const followed = person("a", { isFollowedBySearcher: true });
    expect(resultContext(followed, " ")).toBeNull();
    expect(resultContext(followed, "a")).toBe("youFollow");
    expect(resultContext(person("a"), "a")).toBe("searchResult");
  });

  it("is made of known people and results", async () => {
    const { backend, scopeId } = await active();
    const [known] = await unwrap(backend.commands.knownPeople(scopeId));
    if (!known) throw new Error("nobody is known");
    expect(knownCandidate(known)).toMatchObject({ accountIdHex: bo.accountIdHex, searchRadius: null });
    const result: UserSearchResult = {
      accountIdHex: "AB",
      npub: "npub1",
      radius: 255,
      isFollowedBySearcher: false,
      matchedField: "name",
      matchQuality: "exact",
      profile: null,
      pictureUrl: null,
    };
    expect(foundCandidate(result)).toMatchObject({ accountIdHex: "ab", searchRadius: 255, lastActivityAt: 0 });
  });
});
