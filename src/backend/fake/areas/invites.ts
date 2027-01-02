// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation tokens. The answers and refusals are those of core/crates/domain/src/api/invites.rs and
// core/crates/domain/src/chats/invites/ (docs/invite-protocol.md).
import type { Invite, InviteError, InviteErrorCode, InviteJoined } from "../../backend";
import type { FakeAccountState } from "../accounts";
import type { FakeArea, FakeContext } from "../context";
import type { FakeGroupState } from "../groups";
import { scopedCommands } from "../scoped";
import { parsed } from "./groups";

/** How long a link lasts: 7 days. */
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;

type Answer<Data> = { status: "ok"; data: Data } | { status: "error"; error: InviteError };
const ok = <Data>(data: Data): Answer<Data> => ({ status: "ok", data });
const failed = (code: InviteErrorCode): Answer<never> => ({ status: "error", error: { code } });

interface FakeInvite {
  token: string;
  forName: string | null;
  madeAtMs: number;
  state: "open" | "used" | "off";
  usedBy: string | null;
  groupIdHex: string | null;
}

/** What a test, or a screen in the browser, does with the invites of the fake (`backend.invites`). */
export interface FakeInviteControl {
  /** Makes a link of the active account, as `makeInvite` does, and answers its token; null without an active account. */
  invite(forName: string | null): string | null;
  /**
   * Somebody opens the active account's invite link `token` and the app accepts their request, as the Rust side does
   * when their token arrives: the invite is used, the chat of two is there, and `inviteJoined` is told. False, and
   * nothing happens, when the token would not be honoured (unknown, used, turned off, 7 days old): that stays a request.
   * Also false when the account has a chat of two with them already: their token lands there, and it is no request.
   */
  join(token: string, joinerIdHex: string): boolean;
  /** Makes an invite of the active account as old as `ageMs`, to show one that ran out. */
  age(token: string, ageMs: number): void;
}

export interface FakeInviteState {
  control: FakeInviteControl;
  /** The account's invites, the newest first, as `invites` answers. */
  list(accountIdHex: string): Invite[];
  make(accountIdHex: string, forName: string | null): Invite;
  turnOff(accountIdHex: string, token: string): Answer<Invite>;
  /** Whether the account sent a token in the chat before; marks it sent. */
  sendOnce(accountIdHex: string, groupIdHex: string): boolean;
  /** Runs `listener` with the account when one of its invites is made, turned off, used or aged (`InviteChanges`). */
  onChange(listener: (accountIdHex: string) => void): void;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function createFakeInvites(
  emit: FakeContext["emit"],
  accounts: FakeAccountState,
  groups: FakeGroupState,
  activeAccount: () => string | undefined,
): FakeInviteState {
  const byAccount = new Map<string, FakeInvite[]>();
  const sent = new Set<string>();
  const listeners: ((accountIdHex: string) => void)[] = [];
  const changed = (accountIdHex: string) => {
    for (const listener of [...listeners]) listener(accountIdHex);
  };
  const of = (accountIdHex: string) => {
    const known = byAccount.get(accountIdHex) ?? [];
    byAccount.set(accountIdHex, known);
    return known;
  };

  function shown(accountIdHex: string, invite: FakeInvite): Invite {
    const npub = accounts.list().accounts.find((account) => account.accountIdHex === accountIdHex)?.npub ?? accountIdHex;
    const expiresAtMs = invite.madeAtMs + INVITE_LIFETIME_MS;
    const expired = invite.state === "open" && Date.now() >= expiresAtMs;
    return {
      token: invite.token,
      link: `https://on.peoples.chat/${npub}#${invite.token}`,
      forName: invite.forName,
      madeAtMs: invite.madeAtMs,
      expiresAtMs,
      state: expired ? "expired" : invite.state,
      usedByAccountIdHex: invite.usedBy,
      groupIdHex: invite.groupIdHex,
    };
  }

  const control: FakeInviteControl = {
    invite(forName) {
      const accountIdHex = activeAccount();
      return accountIdHex === undefined ? null : make(accountIdHex, forName).token;
    },
    join(token, joinerIdHex) {
      const accountIdHex = activeAccount();
      const invite = accountIdHex === undefined ? undefined : of(accountIdHex).find((one) => one.token === token);
      if (accountIdHex === undefined || !invite || shown(accountIdHex, invite).state !== "open") return false;
      const joiner = joinerIdHex.toLowerCase();
      const both = [accountIdHex, joiner];
      // Their app finds the chat of two they have and sends the token there: it is no request, and nothing changes.
      const direct = groups
        .of(accountIdHex)
        .some((group) => group.memberIds.length === 2 && group.memberIds.includes(joiner) && !group.archived);
      if (direct) return false;
      const chat = groups.create(accountIdHex, { name: "", memberIds: both, adminIds: both });
      Object.assign(invite, { state: "used", usedBy: joiner, groupIdHex: chat.row.groupIdHex });
      changed(accountIdHex);
      const joined: InviteJoined = {
        accountIdHex,
        groupIdHex: chat.row.groupIdHex,
        joinerAccountIdHex: joiner,
        forName: invite.forName,
      };
      emit("inviteJoined", joined);
      return true;
    },
    age(token, ageMs) {
      const accountIdHex = activeAccount();
      const invite = accountIdHex === undefined ? undefined : of(accountIdHex).find((one) => one.token === token);
      if (!accountIdHex || !invite) return;
      invite.madeAtMs = Date.now() - ageMs;
      changed(accountIdHex);
    },
  };

  function make(accountIdHex: string, forName: string | null): Invite {
    const invite: FakeInvite = {
      token: randomToken(),
      forName: forName?.trim() || null,
      madeAtMs: Date.now(),
      state: "open",
      usedBy: null,
      groupIdHex: null,
    };
    of(accountIdHex).push(invite);
    changed(accountIdHex);
    return shown(accountIdHex, invite);
  }

  return {
    control,
    list: (accountIdHex) => [...of(accountIdHex)].reverse().map((invite) => shown(accountIdHex, invite)),
    make,
    turnOff(accountIdHex, token) {
      const invite = of(accountIdHex).find((one) => one.token === token);
      if (!invite) return failed("inviteUnknown");
      if (invite.state === "used") return failed("inviteSpent");
      invite.state = "off";
      changed(accountIdHex);
      return ok(shown(accountIdHex, invite));
    },
    onChange: (listener) => void listeners.push(listener),
    sendOnce(accountIdHex, groupIdHex) {
      const key = `${accountIdHex}:${groupIdHex}`;
      if (sent.has(key)) return false;
      sent.add(key);
      return true;
    },
  };
}

export const invites = ((context: FakeContext) => {
  const { subscriptions, invites: state } = context;
  const { inScope } = scopedCommands(context);

  /** Runs `work` for the scope's account. Reading and writing the file needs no runtime, as in Rust. */
  function forScope<Data>(scopeId: string, work: (accountIdHex: string) => Answer<Data>): Answer<Data> {
    const accountIdHex = subscriptions.accountOf(scopeId);
    return accountIdHex === undefined ? { status: "error", error: { code: "scopeClosed" } } : work(accountIdHex);
  }

  return {
    makeInvite: async (scopeId: string, forName: string | null) =>
      forScope(scopeId, (accountIdHex) => ok(state.make(accountIdHex, forName))),
    invites: async (scopeId: string) => forScope(scopeId, (accountIdHex) => ok(state.list(accountIdHex))),
    turnOffInvite: async (scopeId: string, token: string) =>
      forScope(scopeId, (accountIdHex) => state.turnOff(accountIdHex, token)),
    sendInviteToken: async (scopeId: string, groupIdHex: string, token: string): Promise<Answer<boolean>> => {
      if (!TOKEN.test(token)) return failed("inviteTokenInvalid");
      const id = parsed(groupIdHex);
      if (typeof id !== "string") return { status: "error", error: id };
      return inScope<boolean>(scopeId, true, (accountIdHex) => ({ status: "ok", data: state.sendOnce(accountIdHex, id) }));
    },
  };
}) satisfies FakeArea;
