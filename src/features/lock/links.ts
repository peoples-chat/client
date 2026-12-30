// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source here any more: what a link, a scanned code or a pasted text names is read by the core
// (`resolveLink`; core/crates/rules/src/links.rs, which names the White Noise files). The page reads no link.
// What the core read of a link, as the screens pass it on.
import type { ResolvedLink } from "../../backend/backend";

/** Where the profile page is, for people without the app (docs/invite-links.md). As `WEB_HOST` in the core. */
export const webHost = "on.peoples.chat";

/** A one-time invite link, read (docs/invite-protocol.md). The token is a secret: it is never logged. */
export interface Invite {
  npub: string;
  token: string;
}

/** A link to somebody, with the invite it may hold. */
export type PersonLink = Extract<ResolvedLink, { type: "profile" | "invite" }>;

/** The invite a link carries: whose it is and its token. Null for any other link. */
export function inviteOf(link: ResolvedLink | null): Invite | null {
  return link?.type === "invite" ? { npub: link.npub, token: link.token } : null;
}

/** Who a scanned code names, with the invite it holds. Codes of chats are for those who are in them already. */
export function personOf(link: ResolvedLink): PersonLink | null {
  return link.type === "profile" || link.type === "invite" ? link : null;
}
