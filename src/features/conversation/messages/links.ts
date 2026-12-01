// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MessageLinkPolicy.swift, Shared/DeepLink.swift,
// Conversation/MessageBubble.swift (MessageExternalLinkConfirmation), Conversation/MarkdownMessageModel.swift
// (allowedLinkURL), Conversation/MessageLinkTarget.swift and whitenoise-android/.../core/ChatLink.kt
// What a link in a message may be, what it does, and what is said before it opens.
import type { Translate } from "../../../i18n";
import { profileNpub } from "./bech32";
import type { Block, Run } from "./markdown";
import { decodePunycodeLabel } from "./punycode";
import { addressLine, elided, graphemePrefix, graphemeSuffix, scalarBudget, scalarPrefix, textRun } from "./sanitize";

export type LinkAction =
  | { type: "openProfile"; npub: string }
  | { type: "openChat"; groupIdHex: string }
  | { type: "confirmExternal"; url: string }
  | { type: "blocked" };

const external = ["http:", "https:", "mailto:", "tel:"];
/** Links other Marmot apps make. */
const interop = ["marmot:", "marmot-staging:", "whitenoise:", "whitenoise-staging:"];
const maxUrlLength = 2048;
/** MDK takes group ids of up to 255 bytes; those it makes have 16. */
const groupId = /^(?:[0-9a-f]{2}){1,255}$/;

const blocked: LinkAction = { type: "blocked" };

/** What a destination in a message is as an address; `null` when it may not be a link. */
export function allowedLink(raw: string, classification?: string): string | null {
  if (classification === "dangerous" || classification === "sensitive") return null;
  const bounded = scalarPrefix(raw, maxUrlLength * scalarBudget);
  // Cut off it would lead somewhere else.
  if (bounded.cut) return null;
  const text = textRun(bounded.text).trim();
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  return [...external, ...interop, "nostr:"].includes(url.protocol) ? url.href : null;
}

export function linkAction(raw: string): LinkAction {
  if (!URL.canParse(raw)) return blocked;
  const url = new URL(raw);
  if (external.includes(url.protocol)) return { type: "confirmExternal", url: url.href };
  const npub = url.protocol === "nostr:" ? profileNpub(url.pathname) : null;
  if (npub) return { type: "openProfile", npub };
  return interop.includes(url.protocol) ? appLink(url) : blocked;
}

function appLink(url: URL): LinkAction {
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  const [first = ""] = parts;
  if (host === "chat") {
    const id = first.toLowerCase();
    const plain = url.username === "" && url.password === "" && url.port === "";
    return plain && parts.length === 1 && groupId.test(id) ? { type: "openChat", groupIdHex: id } : blocked;
  }
  // `marmot://<npub>` as well.
  const npub = (host === "profile" ? profileNpub(first) : null) ?? profileNpub(url.hostname);
  return npub ? { type: "openProfile", npub } : blocked;
}

/** The links of a message, each once. */
export function linkTargets(blocks: Block[]): string[] {
  const links = runsOf(blocks).flatMap(({ link }) =>
    link === undefined || linkAction(link).type === "blocked" ? [] : [link],
  );
  return [...new Set(links)];
}

function runsOf(blocks: Block[]): Run[] {
  return blocks.flatMap((block) => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return block.runs;
      case "quote":
        return runsOf(block.blocks);
      case "list":
        return block.items.flatMap((item) => runsOf(item.blocks));
      default:
        return [];
    }
  });
}

/** What copying each of `links` is called. Those that look the same are numbered. */
export function copyTitles(links: string[], t: Translate): string[] {
  if (links.length === 1) return [t("messages.copy-link")];
  const shown = links.map(linkDisplay);
  return shown.map((link, index) => {
    const same = (until: number) => shown.slice(0, until).filter((other) => other === link).length;
    return t("messages.copy-link-named", { link: same(shown.length) > 1 ? `${link} (${same(index + 1)})` : link });
  });
}

const maxDisplay = 64;

function linkDisplay(raw: string): string {
  const url = new URL(raw);
  const path = url.pathname === "/" ? "" : decoded(url.pathname);
  const query = url.search.length > 1 ? `?${decoded(url.search.slice(1))}` : "";
  const text = textRun(url.hostname === "" ? raw : url.hostname + path + query);
  if (!graphemePrefix(text, maxDisplay).cut) return text;
  const start = Math.floor((maxDisplay - 1) / 2);
  return `${graphemePrefix(text, start).text}…${graphemeSuffix(text, maxDisplay - 1 - start)}`;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const maxHost = 96;
const maxUrl = 180;

/** What a link leads to, before it is opened: the host, with a warning when it can look like another one. */
export function confirmationText(raw: string, t: Translate): { title: string; url: string } {
  const host = URL.canParse(raw) ? hostText(new URL(raw).hostname, t) : null;
  return {
    title: host === null ? t("messages.link-opens") : t("messages.link-opens-host", { host }),
    url: elided(textRun(raw), maxUrl),
  };
}

function hostText(raw: string, t: Translate): string | null {
  const host = textRun(raw);
  if (host === "") return null;
  // It is not shown whole, so it is not decoded either.
  if (host.length > maxHost) return elided(host, maxHost);
  const labels = host.split(".");
  if (!labels.some((label) => label.startsWith("xn--") || /[^\x00-\x7f]/.test(label))) return host;
  const decoded = labels.map((label) => (label.startsWith("xn--") ? (decodePunycodeLabel(label.slice(4)) ?? label) : label));
  // The decoded text is made safe once more: it can hide what the encoded one did not.
  const shown = elided(addressLine(decoded.join(".")) ?? host, maxHost);
  return shown.toLowerCase() === host.toLowerCase()
    ? t("messages.link-idn", { host: shown })
    : t("messages.link-idn-raw", { host: shown, raw: host });
}
