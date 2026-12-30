// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift
// (MessageExternalLinkConfirmation) and Conversation/MessageLinkCopyAction.swift
// What is said about a link in a message. What a link may be and what it does is the core's
// (core/crates/rules/src/link_policy.rs): here are the words.
import type { LinkTarget } from "../../../backend/backend";
import type { Translate } from "../../../i18n";
import type { Block, Run } from "./markdown";

/** The links of a message that lead somewhere, each once. */
export function linkTargets(blocks: Block[]): LinkTarget[] {
  const links = new Map<string, LinkTarget>();
  for (const { link } of runsOf(blocks)) {
    if (link !== undefined && link.action.type !== "blocked" && !links.has(link.url)) links.set(link.url, link);
  }
  return [...links.values()];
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
export function copyTitles(links: readonly LinkTarget[], t: Translate): string[] {
  if (links.length === 1) return [t("messages.copy-link")];
  const shown = links.map(({ display }) => display);
  return shown.map((link, index) => {
    const same = (until: number) => shown.slice(0, until).filter((other) => other === link).length;
    return t("messages.copy-link-named", { link: same(shown.length) > 1 ? `${link} (${same(index + 1)})` : link });
  });
}

/** What a link leads to, before it is opened: the host, with a warning when it can look like another one. */
export function confirmationText({ url, action }: LinkTarget, t: Translate): { title: string; url: string } {
  if (action.type !== "confirmExternal") return { title: t("messages.link-opens"), url };
  const { host } = action;
  const named =
    host === null
      ? null
      : host.type === "plain"
        ? host.host
        : host.type === "idn"
          ? t("messages.link-idn", { host: host.shown })
          : t("messages.link-idn-raw", { host: host.shown, raw: host.raw });
  return {
    title: named === null ? t("messages.link-opens") : t("messages.link-opens-host", { host: named }),
    url: action.shownUrl,
  };
}
