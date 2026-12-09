// SPDX-License-Identifier: AGPL-3.0-only
// UI spec P0 card 9 (docs/invite-protocol.md, section 5): the joiner's side of an invite link. White Noise has none.
import { beforeEach, describe, expect, it } from "vitest";
import type { Commands } from "../../backend/backend";
import { fakePeople } from "../../backend/fake";
import { t } from "../../i18n";
import { invitedChats, invitedChatsKey, invitedReplies, isOwnInvite, joinByInvite } from "./invited";

const [own, inviter] = fakePeople;
const invite = { npub: inviter?.npub ?? "", token: "Ab-_0123456789abcdefgh" };
const scope = { scopeId: "7", accountIdHex: own?.accountIdHex ?? "" };
const group = "ab".repeat(16);

type Joining = Pick<Commands, "startDirectConversation" | "sendInviteToken">;

/** Answers as given, and writes down what was asked. */
function commands(start: Awaited<ReturnType<Joining["startDirectConversation"]>>, sent: Awaited<ReturnType<Joining["sendInviteToken"]>> = { status: "ok", data: true }) {
  const asked: unknown[][] = [];
  const joining: Joining = {
    startDirectConversation: async (...args) => {
      asked.push(["start", ...args]);
      return start;
    },
    sendInviteToken: async (...args) => {
      asked.push(["token", ...args]);
      return sent;
    },
  };
  return { joining, asked };
}

beforeEach(() => localStorage.clear());

describe("joining by an invite", () => {
  it("starts or finds the direct chat with the inviter, then sends the token in it", async () => {
    const { joining, asked } = commands({ status: "ok", data: group });
    expect(await joinByInvite(joining, scope, invite)).toBe(group);
    expect(asked).toEqual([
      ["start", "7", invite.npub, expect.any(Number)],
      ["token", "7", group, invite.token],
    ]);
    expect(invitedChats.get(scope.accountIdHex, group)).toEqual({ inviterAccountIdHex: inviter?.accountIdHex });
  });

  it("takes a chat that was created though the answer says otherwise", async () => {
    const { joining, asked } = commands({
      status: "error",
      error: { code: "CreatedGroupProjectionUnavailable", groupIdHex: group, details: "" },
    } as never);
    expect(await joinByInvite(joining, scope, invite)).toBe(group);
    expect(asked.at(-1)).toEqual(["token", "7", group, invite.token]);
  });

  it("opens the chat though the token could not be sent: the inviter gets a request", async () => {
    const { joining } = commands({ status: "ok", data: group }, { status: "error", error: { code: "runtimeUnavailable" } } as never);
    expect(await joinByInvite(joining, scope, invite)).toBe(group);
  });

  it("fails, sending nothing, when the chat could not be started", async () => {
    const { joining, asked } = commands({ status: "error", error: { code: "StorageBusy", details: "" } } as never);
    await expect(joinByInvite(joining, scope, invite)).rejects.toBeTruthy();
    expect(asked.map(([what]) => what)).toEqual(["start"]);
    expect(invitedChats.get(scope.accountIdHex, group)).toBeNull();
  });

  it("is not for an invite of one of this device's profiles", () => {
    expect(isOwnInvite(invite, [own?.accountIdHex ?? "", (inviter?.accountIdHex ?? "").toUpperCase()])).toBe(true);
    expect(isOwnInvite(invite, [own?.accountIdHex ?? ""])).toBe(false);
  });
});

describe("the joiner's first chat", () => {
  it("offers Hi Emil! and I am here, or Hi! without a name", () => {
    expect(invitedReplies("Emil", t)).toEqual(["Hi Emil!", "I am here"]);
    expect(invitedReplies(null, t)).toEqual(["Hi!", "I am here"]);
  });

  it("is known on this device, and nothing that cannot be read is", () => {
    invitedChats.note(scope.accountIdHex.toUpperCase(), group.toUpperCase(), "cafe");
    expect(invitedChats.get(scope.accountIdHex, group)).toEqual({ inviterAccountIdHex: "cafe" });
    localStorage.setItem(invitedChatsKey, "not json");
    expect(invitedChats.get(scope.accountIdHex, group)).toBeNull();
    localStorage.setItem(invitedChatsKey, JSON.stringify({ [`${scope.accountIdHex}:${group}`]: { inviter: 1 } }));
    expect(invitedChats.get(scope.accountIdHex, group)).toBeNull();
  });
});
