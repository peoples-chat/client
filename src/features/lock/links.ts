// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android's core/ChatLink.kt, whitenoise-ios/Shared/DeepLink.swift and
// Shared/NostrProfileReference.swift (what a reference may be), whitenoise-mac/whitenoise-mac/Core/MarmotProfileLink.swift
// (one part after "profile"). The schemes and the web address are ours.
// Links to people and chats, as the system, a QR code or a paste brings them. They are untrusted.
import { profileNpub } from "../conversation/messages/bech32";

export type AppLink =
  | { kind: "profile"; npub: string }
  | { kind: "chat"; groupIdHex: string }
  /** It names a chat, but none that can be. It never opens another one. */
  | { kind: "malformedChat" };

const appSchemes = ["marmot", "peopleschat"];
/** Where the profile page is, for people without the app (docs/invite-links.md). */
export const webHost = "on.peoples.chat";
const maxLength = 4096;
/** MDK accepts chosen group ids of 1 to 255 bytes; created groups use 16. */
const maxGroupIdBytes = 255;

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

const profile = (reference: string | undefined): AppLink | null => {
  const npub = reference ? profileNpub(reference) : null;
  return npub === null ? null : { kind: "profile", npub };
};

interface Route {
  /** The path's parts, the authority first. */
  segments: string[];
  /** Whether the authority is only a name: no user, no port. */
  plain: boolean;
}

/** `//host/path?query#fragment` or, without the slashes, `host/path?query#fragment`. */
function route(rest: string): Route {
  const path = rest.split(/[?#]/, 1)[0] ?? "";
  if (!path.startsWith("//")) return { segments: path.split("/").filter(Boolean), plain: true };
  const [authority = "", ...parts] = path.slice(2).split("/");
  const host = authority.replace(/^.*@/, "").replace(/:\d*$/, "");
  return { segments: [host, ...parts].filter(Boolean), plain: host === authority };
}

function chat([id, ...more]: string[], plain: boolean): AppLink {
  const groupIdHex = id?.toLowerCase() ?? "";
  const valid =
    plain &&
    more.length === 0 &&
    groupIdHex.length % 2 === 0 &&
    groupIdHex.length <= maxGroupIdBytes * 2 &&
    /^[0-9a-f]+$/.test(groupIdHex);
  return valid ? { kind: "chat", groupIdHex } : { kind: "malformedChat" };
}

function appLink(rest: string): AppLink | null {
  const { segments, plain } = route(rest);
  const [first, ...others] = segments;
  const name = first?.toLowerCase();
  if (name === "chat") return chat(others, plain);
  if (!plain) return null;
  // Exactly one part after it, as whitenoise-mac's MarmotProfileLink.swift asks.
  if (name === "profile") return others.length === 1 ? profile(others[0]) : null;
  // `marmot://npub1…` is tolerated.
  return others.length === 0 ? profile(first) : null;
}

/** `https://on.peoples.chat/npub1…` or `/nprofile1…`, and nothing else there. */
function webLink(rest: string): AppLink | null {
  const { segments, plain } = route(rest);
  const [host, reference, ...more] = segments;
  if (!plain || host?.toLowerCase() !== webHost || more.length > 0) return null;
  return reference && /^(npub1|nprofile1)/i.test(reference) ? profile(reference) : null;
}

/** What a link or a scanned or pasted text names; `null` when it is nothing of ours. */
export function parseLink(raw: string): AppLink | null {
  if (utf8Length(raw) > maxLength) return null;
  const text = raw.trim();
  const [, scheme = "", rest = ""] = /^([a-z][a-z0-9+.-]*):(.*)$/is.exec(text) ?? [];
  const name = scheme.toLowerCase();
  if (appSchemes.includes(name)) return appLink(rest);
  if (name === "nostr") return profile(rest.trim());
  if (name === "https") return webLink(rest);
  return scheme === "" ? profile(text) : null;
}

/** Who a scanned code names. Codes of chats are for those who are in them already. */
export function scannedProfile(raw: string): string | null {
  const link = parseLink(raw);
  return link?.kind === "profile" ? link.npub : null;
}

export type ChatDestination =
  | { kind: "notFound" }
  | { kind: "open"; accountRef: string }
  | { kind: "choose"; accountRefs: string[] };

/** The active account wins when it has the chat; one other account opens at once; several ask. */
export function chatDestination(holders: string[], activeAccountRef: string | null): ChatDestination {
  const [first] = holders;
  if (first === undefined) return { kind: "notFound" };
  if (activeAccountRef !== null && holders.includes(activeAccountRef)) return { kind: "open", accountRef: activeAccountRef };
  return holders.length === 1 ? { kind: "open", accountRef: first } : { kind: "choose", accountRefs: holders };
}
