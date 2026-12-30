// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: what a link names is read and tested in the core (core/crates/rules/src/links_tests.rs, which
// names White Noise's tests). Here is what the page makes of the core's answer.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ResolvedLink } from "../../backend/backend";
import { inviteOf, personOf, webHost } from "./links";

const npub = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
const token = "Ab-_0123456789abcdefgh";
const others: ResolvedLink[] = [
  { type: "chat", groupIdHex: "0123456789abcdef0123456789abcdef" },
  { type: "malformedChat" },
  { type: "unsupported" },
];

describe("what the core read of a link", () => {
  it("is an invite only when the core says so, and then without anything else of the answer", () => {
    expect(inviteOf({ type: "invite", npub, token })).toStrictEqual({ npub, token });
    for (const link of [null, { type: "profile", npub } as const, ...others]) expect(inviteOf(link)).toBeNull();
  });

  it("names a person with a profile or an invite; a code of a chat is nobody's", () => {
    expect(personOf({ type: "profile", npub })).toStrictEqual({ type: "profile", npub });
    expect(personOf({ type: "invite", npub, token })).toStrictEqual({ type: "invite", npub, token });
    for (const link of others) expect(personOf(link)).toBeNull();
  });

  it("is of the web address the core reads", () => {
    expect(readFileSync("core/crates/rules/src/links.rs", "utf8")).toContain(`pub const WEB_HOST: &str = "${webHost}";`);
  });
});
