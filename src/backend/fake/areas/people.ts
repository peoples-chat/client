// SPDX-License-Identifier: AGPL-3.0-only
import type { MemberRef } from "../../backend";
import { type FakeArea, fail, ok } from "../context";
import { fakePeople } from "../fixtures";

export const people = (() => ({
  normalizeMemberRef: async (memberRef: string) => {
    const known = findPerson(memberRef);
    return known ? ok(known) : fail({ code: "InvalidIdentity", details: "invalid Nostr public key" });
  },
})) satisfies FakeArea;

export function findPerson(memberRef: string): MemberRef | undefined {
  const canonical = canonicalMemberRef(memberRef);
  return fakePeople.find((p) => p.npub === canonical || p.accountIdHex === canonical.toLowerCase());
}

/** As `canonical_member_ref` in src-tauri/src/ids.rs. */
function canonicalMemberRef(memberRef: string): string {
  const [bare = ""] = memberRef
    .trim()
    .replace(/^nostr:/, "")
    .replace(/^marmot:\/\/profile\//, "")
    .split(/[?#]/);
  return bare.replace(/^\/+|\/+$/g, "").trim();
}
