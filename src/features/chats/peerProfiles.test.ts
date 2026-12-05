// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import type { PersonProfile } from "../../backend/backend";
import { presented } from "../../backend/fake/chats";
import { fakeChat } from "./fixtures";
import { cooldownMs, peersToWarm, ProfileWarmup } from "./peerProfiles";

const peer = "ab".repeat(32);
const found = (profile: PersonProfile["profile"]) => ({
  status: "ok" as const,
  data: { accountIdHex: peer, npub: "npub1x", displayName: null, pseudonym: "Quiet Heron", profile, pictureUrl: null, website: null },
});
const named = {
  name: "Bob",
  displayName: null,
  about: null,
  picture: null,
  banner: null,
  nip05: null,
  lud16: null,
};
const settle = () => new Promise((done) => setTimeout(done, 0));

describe("which peers", () => {
  it("are those of direct chats MDK could not name, once each, and no group's", () => {
    const unnamed = { presentation: { titleSource: "peerFallback" as const } };
    const rows = [
      presented(fakeChat({ title: "", direct: true, ...unnamed }, 1)),
      presented(fakeChat({ title: "Bob", direct: true }, 2)),
      presented(fakeChat({ title: "Team", ...unnamed }, 3)),
      presented(fakeChat({ title: "", direct: true, presentation: { titleSource: "peerFallback", peerId: null } }, 4)),
    ];
    const first = rows[0]?.presentation.peerId ?? "";
    expect(peersToWarm([...rows, ...rows])).toEqual([first]);
  });
});

describe("the cooldown", () => {
  it("is a minute, twice as long each time, at most an hour, as White Noise's", () => {
    expect([1, 2, 3, 6, 7, 20].map(cooldownMs)).toEqual([60_000, 120_000, 240_000, 1_920_000, 3_600_000, 3_600_000]);
  });
});

describe("the warm-up", () => {
  it("asks once while a fetch runs", async () => {
    const refresh = vi.fn(async () => found(named));
    const warmup = new ProfileWarmup(refresh);
    warmup.warm(peer);
    warmup.warm(peer.toUpperCase());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(peer);
    await settle();
    warmup.warm(peer);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("holds back a profile that was not found until its cooldown is over", async () => {
    let now = 0;
    const refresh = vi.fn(async () => found(null));
    const warmup = new ProfileWarmup(refresh, () => now);
    warmup.warm(peer);
    await settle();
    warmup.warm(peer);
    expect(refresh).toHaveBeenCalledTimes(1);
    now = 60_000;
    warmup.warm(peer);
    await settle();
    now = 60_000 + 119_999;
    warmup.warm(peer);
    expect(refresh).toHaveBeenCalledTimes(2);
    now = 180_000;
    warmup.warm(peer);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("asks again after an error, which is not a profile that was not found", async () => {
    const refresh = vi
      .fn<() => Promise<ReturnType<typeof found> | { status: "error"; error: { code: "NoUsableRelay" } }>>()
      .mockResolvedValueOnce({ status: "error", error: { code: "NoUsableRelay" } })
      .mockRejectedValueOnce(new Error("gone"))
      .mockResolvedValue(found(named));
    const warmup = new ProfileWarmup(refresh as never);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      warmup.warm(peer);
      await settle();
    }
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});
