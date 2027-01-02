// SPDX-License-Identifier: AGPL-3.0-only
// The avatar store: which pictures it asks MDK for and when, which one a target or a person has, and what a screen draws.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  avatarBatches,
  avatarStore,
  createAvatarStore,
  MAX_AVATAR_BATCH,
  useAvatarSrc,
  useConversationAvatars,
  usePersonAvatarSrc,
} from "./avatars";
import type { AvatarAsset, ConversationIdentity } from "./backend";
import { unwrap } from "./call";
import { BackendProvider } from "./context";
import { createFakeBackend, type FakeBackend, fail, fakePeople } from "./fake";
import { avatarSrc, profilePictureSrc } from "./people";

afterEach(cleanup);

const ready = (target: string, change: Partial<AvatarAsset> = {}): AvatarAsset => ({
  target,
  reference: `ref-${target}`,
  availability: "ready",
  acquisition: null,
  contentRevision: "2",
  byteCount: 10,
  ...change,
});
const missing = (target: string, change: Partial<AvatarAsset> = {}): AvatarAsset =>
  ready(target, { reference: null, availability: "missing", acquisition: "idle", contentRevision: "0", ...change });

async function active(): Promise<{ backend: FakeBackend; scopeId: string; asked: () => string[][] }> {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(fakePeople[0]?.accountIdHex ?? ""));
  const request = vi.spyOn(backend.commands, "requestAvatarAssets");
  return { backend, scopeId, asked: () => request.mock.calls.map(([, targets]) => targets) };
}

/** After the turn in which rows asked, and the answers. */
const settled = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

describe("the avatar store", () => {
  it("asks in sorted batches of 16, each target once", () => {
    const targets = Array.from({ length: 40 }, (_, index) => `t${String(index).padStart(2, "0")}`);
    const batches = avatarBatches([...targets].reverse().concat(targets));
    expect(batches.map((batch) => batch.length)).toEqual([MAX_AVATAR_BATCH, MAX_AVATAR_BATCH, 8]);
    expect(batches.flat()).toEqual(targets);
  });

  it("asks MDK for the pictures on screen that are not fetched, in one call for the rows of a screen", async () => {
    const { backend, scopeId, asked } = await active();
    const store = createAvatarStore(backend, scopeId);
    // Every row loads its own picture, as the rows of a list do.
    store.load([missing("b")]);
    store.load([ready("r")]);
    store.load([missing("a"), null, undefined]);
    store.load([ready("s", { availability: "stale" }), ready("s2", { availability: "stale", acquisition: "idle" })]);
    for (const acquisition of ["queued", "fetching", "retryScheduled", "blocked"] as const) {
      store.load([missing(acquisition, { acquisition })]);
    }
    store.load([ready("gone", { availability: "invalidated", reference: null })]);
    expect(asked()).toEqual([]);
    await settled();
    // Not what is fetched, under way or refused; a stale one that nothing asked for is asked for.
    expect(asked()).toEqual([["a", "b", "s", "s2"]]);
    // MDK answered with the pictures: they are the targets' now.
    expect(store.asset("a")).toMatchObject({ availability: "ready", reference: "a" });
    expect(store.asset("r")).toEqual(ready("r"));
  });

  it("asks for more than 16 in several calls", async () => {
    const { backend, scopeId, asked } = await active();
    const store = createAvatarStore(backend, scopeId);
    store.load(Array.from({ length: 20 }, (_, index) => missing(`t${index}`)));
    await settled();
    expect(asked().map((batch) => batch.length)).toEqual([16, 4]);
  });

  it("does not ask again for a row that is drawn again, but does once its state moved", async () => {
    const { backend, scopeId } = await active();
    // MDK has nothing to fetch for it: the row stays as it was.
    const request = vi.spyOn(backend.commands, "requestAvatarAssets").mockImplementation(async (_scope, targets) => ({
      status: "ok",
      data: targets.map((target) => missing(target)),
    }));
    const store = createAvatarStore(backend, scopeId);
    store.load([missing("a")]);
    await settled();
    store.load([missing("a")]);
    store.load([{ ...missing("a") }]);
    await settled();
    expect(request).toHaveBeenCalledTimes(1);
    // The picture changed and the old one is kept meanwhile: that is asked for.
    store.load([ready("a", { availability: "stale", acquisition: "idle", contentRevision: "5" })]);
    await settled();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("asks again after a call that failed, and keeps the initials meanwhile", async () => {
    const { backend, scopeId } = await active();
    const request = vi.spyOn(backend.commands, "requestAvatarAssets");
    request.mockResolvedValueOnce(fail({ code: "RuntimeStopping" }));
    const store = createAvatarStore(backend, scopeId);
    store.load([missing("a")]);
    await settled();
    expect(store.asset("a")).toEqual(missing("a"));
    store.load([missing("a")]);
    await settled();
    expect(request).toHaveBeenCalledTimes(2);
    expect(store.asset("a")?.availability).toBe("ready");
  });

  it("keeps the newest picture of a target, and tells its listeners only of a change", async () => {
    const { backend, scopeId } = await active();
    const store = createAvatarStore(backend, scopeId);
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    store.load([ready("a", { contentRevision: "4" })]);
    store.load([ready("a", { contentRevision: "4" })]);
    expect(heard).toHaveBeenCalledTimes(1);
    // An answer that is older than what a row brought meanwhile.
    store.load([ready("a", { contentRevision: "3", reference: "old" })]);
    expect(store.asset("a")?.reference).toBe("ref-a");
    store.load([ready("a", { contentRevision: "5", reference: "new" })]);
    expect(store.asset("a")?.reference).toBe("new");
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    store.load([ready("a", { contentRevision: "6" })]);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("finds a person's picture in the conversation first, then in their direct chat", async () => {
    const { backend, scopeId, asked } = await active();
    const store = createAvatarStore(backend, scopeId);
    expect(store.person("AA")).toBeUndefined();
    store.notePerson("AA", "directChat", { asset: ready("chat"), pictureUrl: "https://p.example/a.jpg" });
    expect(store.person("aa")).toEqual({ asset: ready("chat"), pictureUrl: "https://p.example/a.jpg" });
    // One that cannot be drawn yet does not hide one that can.
    store.notePerson("aa", "conversation", { asset: missing("spoken"), pictureUrl: null });
    expect(store.person("aa")?.asset).toEqual(ready("chat"));
    store.load([ready("spoken")]);
    expect(store.person("aa")?.asset).toEqual(ready("spoken"));
    // The same object until something changes, for a screen that follows it.
    expect(store.person("aa")).toBe(store.person("aa"));
    // Remembering whose picture it is asks for nothing: a row that shows it does.
    await settled();
    expect(asked()).toEqual([]);
  });

  it("forgets every picture when the cache is cleared, and asks again", async () => {
    const { backend, scopeId, asked } = await active();
    const store = createAvatarStore(backend, scopeId);
    store.load([missing("a")]);
    await settled();
    store.clear();
    expect(store.asset("a")).toBeUndefined();
    store.load([missing("a")]);
    await settled();
    expect(asked()).toEqual([["a"], ["a"]]);
  });

  it("is one per scope", async () => {
    const { backend, scopeId } = await active();
    expect(avatarStore(backend, scopeId)).toBe(avatarStore(backend, scopeId));
    expect(avatarStore(backend, "other")).not.toBe(avatarStore(backend, scopeId));
  });
});

describe("the picture a screen draws", () => {
  const within = (backend: FakeBackend) =>
    function Wrapper({ children }: { children: ReactNode }) {
      return <BackendProvider backend={backend}>{children}</BackendProvider>;
    };

  it("is the one MDK keeps, else the one the profile names, else none", async () => {
    const { backend, scopeId } = await active();
    const wrapper = within(backend);
    const url = "https://p.example/a.jpg";
    const kept = renderHook(() => useAvatarSrc(scopeId, ready("a"), url), { wrapper });
    expect(kept.result.current).toBe(avatarSrc(backend, scopeId, ready("a")));
    const named = renderHook(() => useAvatarSrc(scopeId, null, url), { wrapper });
    expect(named.result.current).toBe(profilePictureSrc(backend, scopeId, url));
    expect(renderHook(() => useAvatarSrc(scopeId, null), { wrapper }).result.current).toBeNull();
    // No account is active, or the component is shown on its own.
    expect(renderHook(() => useAvatarSrc(null, ready("a"), url), { wrapper }).result.current).toBeNull();
    expect(renderHook(() => useAvatarSrc(scopeId, ready("a"), url)).result.current).toBeNull();
  });

  it("appears once MDK has fetched what the row asked for", async () => {
    const { backend, scopeId, asked } = await active();
    const asset = missing("late");
    const { result } = renderHook(() => useAvatarSrc(scopeId, asset), { wrapper: within(backend) });
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toBe(avatarSrc(backend, scopeId, ready("late", { reference: "late", contentRevision: "1" }))));
    expect(asked()).toEqual([["late"]]);
  });

  it("of an open conversation is asked for, and those of its people when a row shows them", async () => {
    const { backend, scopeId, asked } = await active();
    const wrapper = within(backend);
    const identity = (accountIdHex: string, change: Partial<ConversationIdentity>): ConversationIdentity => ({
      accountIdHex,
      displayName: accountIdHex,
      nickname: null,
      avatar: { type: "placeholder", stableSeed: accountIdHex, source: "peerFallback" },
      hasCachedProfile: true,
      avatarAsset: null,
      ...change,
    });
    const url = "https://p.example/b.jpg";
    const identities = new Map([
      ["aa", identity("aa", { avatarAsset: missing("aa-here") })],
      ["bb", identity("bb", { avatar: { type: "remoteImage", url, cacheKey: "k" } })],
      ["cc", identity("cc", {})],
    ]);
    renderHook(() => useConversationAvatars(scopeId, { avatarAsset: missing("group") }, identities), { wrapper });
    await settled();
    expect(asked()).toEqual([["group"]]);
    expect(avatarStore(backend, scopeId).asset("group")?.availability).toBe("ready");

    const named = renderHook(() => usePersonAvatarSrc(scopeId, "BB"), { wrapper });
    expect(named.result.current).toBe(profilePictureSrc(backend, scopeId, url));
    expect(renderHook(() => usePersonAvatarSrc(scopeId, "cc"), { wrapper }).result.current).toBeNull();
    expect(renderHook(() => usePersonAvatarSrc(scopeId, "nobody"), { wrapper }).result.current).toBeNull();
    const shown = renderHook(() => usePersonAvatarSrc(scopeId, "aa"), { wrapper });
    expect(shown.result.current).toBeNull();
    await waitFor(() => expect(shown.result.current).toMatch(/^data:image/));
    expect(asked()).toEqual([["group"], ["aa-here"]]);
  });
});
