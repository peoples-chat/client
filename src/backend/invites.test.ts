// SPDX-License-Identifier: AGPL-3.0-only
// One-time invites over the fake, as core/crates/domain/src/chats/invites/ answers them, and what the real commands send.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { InviteJoined } from "./backend";
import { createFakeBackend, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [alice, bob, carol] = fakePeople;
if (!alice || !bob || !carol) throw new Error("the fake knows too few people");

afterEach(() => clearMocks());

const refusal = (code: string) => ({ status: "error", error: { code } });

/** The data of an answer; an invite command's error is no `OpenError`, which `call.ts`'s `unwrap` takes. */
async function unwrap<Data>(answer: Promise<{ status: "ok"; data: Data } | { status: "error"; error: unknown }>) {
  const answered = await answer;
  if (answered.status === "error") throw new Error(JSON.stringify(answered.error));
  return answered.data;
}
const DAY_MS = 24 * 60 * 60 * 1000;

async function active() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(alice?.accountIdHex ?? ""));
  return { backend, commands: backend.commands, scopeId };
}

/** Two people Alice has no chat of two with, as somebody who opens her link usually is. */
async function strangers(commands: Awaited<ReturnType<typeof active>>["commands"], scopeId: string) {
  const found = [];
  for (const person of fakePeople.slice(1)) {
    if ((await unwrap(commands.existingDirectConversation(scopeId, person.npub))) === null) found.push(person);
  }
  const [first, second] = found;
  if (!first || !second) throw new Error("the fake has too few strangers");
  return [first, second] as const;
}

describe("an invite", () => {
  it("is a link to the account with a token after the hash, open for 7 days", async () => {
    const { commands, scopeId } = await active();
    const invite = await unwrap(commands.makeInvite(scopeId, " Emil "));
    expect(invite.token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(invite.link).toBe(`https://on.peoples.chat/${alice.npub}#${invite.token}`);
    expect(invite).toMatchObject({ forName: "Emil", state: "open", usedByAccountIdHex: null, groupIdHex: null });
    expect(invite.expiresAtMs - invite.madeAtMs).toBe(7 * DAY_MS);
    expect((await unwrap(commands.makeInvite(scopeId, " "))).forName).toBeNull();
  });

  it("is listed newest first, and turned off stays off", async () => {
    const { commands, scopeId } = await active();
    const first = await unwrap(commands.makeInvite(scopeId, null));
    const second = await unwrap(commands.makeInvite(scopeId, "Dani"));
    expect((await unwrap(commands.invites(scopeId))).map((one) => one.token)).toEqual([second.token, first.token]);
    expect((await unwrap(commands.turnOffInvite(scopeId, first.token))).state).toBe("off");
    expect((await unwrap(commands.invites(scopeId))).map((one) => one.state)).toEqual(["open", "off"]);
    expect(await commands.turnOffInvite(scopeId, "AAAAAAAAAAAAAAAAAAAAAA")).toEqual(refusal("inviteUnknown"));
  });

  it("runs out after 7 days", async () => {
    const { backend, commands, scopeId } = await active();
    const invite = await unwrap(commands.makeInvite(scopeId, null));
    backend.inviting.age(invite.token, 7 * DAY_MS);
    expect((await unwrap(commands.invites(scopeId)))[0]?.state).toBe("expired");
    expect(backend.inviting.join(invite.token, bob.accountIdHex)).toBe(false);
  });
});

describe("joining", () => {
  it("opens the chat, tells inviteJoined with whom it was for, and spends the link", async () => {
    const { backend, commands, scopeId } = await active();
    const joined: InviteJoined[] = [];
    await backend.listen("inviteJoined", (payload) => void joined.push(payload));
    const [joiner, second] = await strangers(commands, scopeId);
    const invite = await unwrap(commands.makeInvite(scopeId, "Bo"));

    expect(backend.inviting.join(invite.token, joiner.accountIdHex)).toBe(true);
    const groupIdHex = joined[0]?.groupIdHex ?? "";
    expect(joined).toEqual([
      { accountIdHex: alice.accountIdHex, groupIdHex, joinerAccountIdHex: joiner.accountIdHex, forName: "Bo" },
    ]);
    const chat = await unwrap(commands.existingDirectConversation(scopeId, joiner.npub));
    expect(chat).toMatchObject({ groupIdHex, pendingConfirmation: false });
    expect((await unwrap(commands.invites(scopeId)))[0]).toMatchObject({
      state: "used",
      usedByAccountIdHex: joiner.accountIdHex,
      groupIdHex,
    });

    // A second person on the same link stays a request: nothing is accepted, and a used link cannot be turned off.
    expect(backend.inviting.join(invite.token, second.accountIdHex)).toBe(false);
    expect(joined).toHaveLength(1);
    expect(await commands.turnOffInvite(scopeId, invite.token)).toEqual(refusal("inviteSpent"));
  });

  it("changes nothing for somebody the account has a chat with already", async () => {
    const { backend, commands, scopeId } = await active();
    const invite = await unwrap(commands.makeInvite(scopeId, null));
    await unwrap(commands.startDirectConversation(scopeId, carol.npub, 0));
    expect(backend.inviting.join(invite.token, carol.accountIdHex)).toBe(false);
    expect((await unwrap(commands.invites(scopeId)))[0]?.state).toBe("open");
  });

  it("does not happen on a link that was turned off", async () => {
    const { backend, commands, scopeId } = await active();
    const invite = await unwrap(commands.makeInvite(scopeId, null));
    await unwrap(commands.turnOffInvite(scopeId, invite.token));
    expect(backend.inviting.join(invite.token, bob.accountIdHex)).toBe(false);
  });

  it("sends the token once per chat, and only a token", async () => {
    const { commands, scopeId } = await active();
    const group = await unwrap(commands.startDirectConversation(scopeId, bob.npub, 0));
    expect(await commands.sendInviteToken(scopeId, group, "not a token")).toEqual(refusal("inviteTokenInvalid"));
    expect(await unwrap(commands.sendInviteToken(scopeId, group, "AAAAAAAAAAAAAAAAAAAAAA"))).toBe(true);
    expect(await unwrap(commands.sendInviteToken(scopeId, group, "BBBBBBBBBBBBBBBBBBBBBB"))).toBe(false);
  });

  it("needs the scope that is open", async () => {
    const { commands } = await active();
    expect(await commands.makeInvite("999", null)).toEqual(refusal("scopeClosed"));
  });
});

describe("the real commands", () => {
  it("send their arguments as Rust names them", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return command === "send_invite_token" ? true : [];
    });
    const { commands } = createTauriBackend();
    await commands.makeInvite("1", "Emil");
    await commands.invites("1");
    await commands.turnOffInvite("1", "t");
    await commands.sendInviteToken("1", "ab", "t");
    expect(calls).toEqual([
      ["make_invite", { scopeId: "1", forName: "Emil" }],
      ["invites", { scopeId: "1" }],
      ["turn_off_invite", { scopeId: "1", token: "t" }],
      ["send_invite_token", { scopeId: "1", groupIdHex: "ab", token: "t" }],
    ]);
  });
});
