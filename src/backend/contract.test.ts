// SPDX-License-Identifier: AGPL-3.0-only
// The typed errors, over both implementations of the back end.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import { type Backend, type CommandError, type ErrorCode, errorCodes } from "./backend";
import { createFakeBackend, fail, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

const [known] = fakePeople;
if (!known) throw new Error("the fake knows nobody");

afterEach(() => clearMocks());

/** The real front-end side, with `answer` in the place of Rust. */
function tauriBackend(answer: (command: string, args: unknown) => unknown): Backend {
  mockIPC(answer);
  return createTauriBackend();
}

describe("errors", () => {
  it("have a code for each variant, and no other", () => {
    expectTypeOf<(typeof errorCodes)[number]>().toEqualTypeOf<ErrorCode>();
    expect(new Set(errorCodes).size).toBe(errorCodes.length);
  });

  it("carry their code's data, typed", () => {
    expectTypeOf<Extract<CommandError, { code: "MissingKeyPackage" }>>().toEqualTypeOf<{
      code: "MissingKeyPackage";
      account: string;
      reason: "notFound" | "obsoleteOnly";
    }>();
    // Too large for a JavaScript number.
    expectTypeOf<Extract<CommandError, { code: "MediaReferenceEpochUnsettled" }>["sourceEpoch"]>().toEqualTypeOf<string>();
  });
});

describe("a command that can fail", () => {
  it("sends its arguments and answers with the data", async () => {
    const calls: unknown[] = [];
    const backend = tauriBackend((command, args) => {
      calls.push([command, args]);
      return known;
    });
    expect(await backend.commands.normalizeMemberRef("alice")).toEqual({ status: "ok", data: known });
    expect(calls).toEqual([["normalize_member_ref", { memberRef: "alice" }]]);
  });

  it("answers with Rust's error instead of throwing", async () => {
    const error: CommandError = { code: "InvalidIdentity", details: "invalid Nostr public key" };
    const backend = tauriBackend(() => Promise.reject(error));
    expect(await backend.commands.normalizeMemberRef("nobody")).toEqual({ status: "error", error });
  });

  it.each([
    ["text", 'invalid args `memberRef`: invalid type: string "nsec1secret"'],
    ["an object without a code", { message: "nsec1secret" }],
    ["nothing", null],
  ])("throws when the call itself is refused with %s, without repeating it", async (_, reason) => {
    const backend = tauriBackend(() => Promise.reject(reason));
    const thrown = await backend.commands.normalizeMemberRef("nsec1secret").then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(thrown).toEqual(new Error("The back end refused the call."));
  });

  it("throws what is a JavaScript error", async () => {
    const backend = tauriBackend(() => {
      throw new TypeError("broken");
    });
    await expect(backend.commands.normalizeMemberRef("alice")).rejects.toThrow(TypeError);
  });
});

describe("the fake", () => {
  it.each([
    known.accountIdHex,
    known.accountIdHex.toUpperCase(),
    `  ${known.npub} `,
    `nostr:${known.npub}`,
    `marmot://profile/${known.npub}/?from=qr#top`,
    `nostr:marmot://profile/${known.accountIdHex}`,
  ])("finds a person from %s, as Rust does", async (text) => {
    const result = await createFakeBackend().commands.normalizeMemberRef(text);
    expect(result).toEqual({ status: "ok", data: known });
  });

  it.each(["", "  ", "marmot://profile/", "not-a-public-key", "npub1x"])("refuses %j, as Rust does", async (text) => {
    const result = await createFakeBackend().commands.normalizeMemberRef(text);
    expect(result).toEqual(fail({ code: "InvalidIdentity", details: "invalid Nostr public key" }));
  });

  it("can fail in any way a screen has to show", async () => {
    const backend = createFakeBackend({ normalizeMemberRef: async () => fail({ code: "RuntimeBusy" }) });
    expect(await backend.commands.normalizeMemberRef("alice")).toEqual(fail({ code: "RuntimeBusy" }));
  });
});
