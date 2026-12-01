// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/GroupSystemEventPresentation.swift
// What happened in a group, in words that say "you" and can be translated.
import type { ChatListMessagePreview } from "../../backend/backend";
import type { Translate } from "../../i18n";
import { groupName, personName, singleLine } from "./text";

type GroupSystemEvent = NonNullable<ChatListMessagePreview["groupSystem"]>;

export interface SystemEventNaming {
  ownAccountIdHex: string | null;
  locale: string;
  t: Translate;
}

/** `null` for a member's claim, and when there is nothing to say. */
export function groupSystemText(event: GroupSystemEvent, sender: string, naming: SystemEventNaming): string | null {
  if (event.provenance !== "authenticatedGroupState") return null;
  const { t } = naming;
  const own = accountId(naming.ownAccountIdHex);
  const name = (id: string) => {
    const known =
      id === accountId(event.actorAccountIdHex)
        ? event.actorDisplayName
        : id === accountId(event.subjectAccountIdHex)
          ? event.subjectDisplayName
          : null;
    return personName(known) ?? t("chats.unknown-user");
  };
  const person = (id: string | null) => (id === null ? null : id === own ? ("you" as const) : { name: name(id) });

  const actor = person(accountId(event.actorAccountIdHex) ?? accountId(sender));
  const subject = person(accountId(event.subjectAccountIdHex));
  const actorName = actor && actor !== "you" ? actor.name : null;
  const subjectName = subject && subject !== "you" ? subject.name : null;

  /** The five ways to say that somebody did something to somebody. */
  function between(kind: "added" | "removed" | "made-admin" | "unmade-admin"): string | null {
    if (subject === null) return null;
    if (subject === "you") {
      return actorName !== null ? t(`chats.system-${kind}-you`, { actor: actorName }) : t(`chats.system-you-${kind}`);
    }
    const values = { subject: subject.name };
    if (actor === "you") return t(`chats.system-${kind}-by-you`, values);
    return actorName !== null
      ? t(`chats.system-${kind}-by`, { ...values, actor: actorName })
      : t(`chats.system-${kind}`, values);
  }

  const typed = (): string | null => {
    switch (event.systemType.trim()) {
      case "member_added":
        return between("added");
      case "member_removed":
        return between("removed");
      case "member_left": {
        if ((actor ?? subject) === "you") return t("chats.system-you-left");
        const leaving = actorName ?? subjectName;
        return leaving === null ? null : t("chats.system-left", { actor: leaving });
      }
      case "admin_added":
        return between("made-admin");
      case "admin_removed":
        return between("unmade-admin");
      case "group_renamed": {
        const group = groupName(event.name);
        if (group === null) return t("chats.system-renamed");
        if (actor === "you") return t("chats.system-renamed-by-you", { group });
        return actorName !== null
          ? t("chats.system-renamed-by", { actor: actorName, group })
          : t("chats.system-renamed-to", { group });
      }
      case "group_avatar_changed":
        if (actor === "you") return t("chats.system-photo-by-you");
        return actorName !== null ? t("chats.system-photo-by", { actor: actorName }) : t("chats.system-photo");
      case "disappearing_timer_changed":
        return timer();
      default:
        return null;
    }
  };

  function timer(): string | null {
    const { oldRetentionSeconds: before, newRetentionSeconds: after } = event;
    if (after === null || after === undefined) return null;
    const by = actor === "you" ? "-by-you" : actorName !== null ? "-by" : "";
    const values = { actor: actorName ?? "" };
    if (after === 0) return t(`chats.system-timer-off${by}`, values);
    const to = durationText(after, naming.locale);
    if (before && before !== after) {
      return t(`chats.system-timer-changed${by}`, { ...values, from: durationText(before, naming.locale), to });
    }
    return t(`chats.system-timer-set${by}`, { ...values, to });
  }

  const said = typed() ?? singleLine(event.text, 100);
  if (said) return said;
  const phrase = singleLine(event.systemType.replaceAll("_", " "), 100);
  return phrase && phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** An exact length of time, with its two largest units. */
export function durationText(seconds: number, locale: string): string {
  const units = [
    ["day", Math.floor(seconds / 86_400)],
    ["hour", Math.floor((seconds % 86_400) / 3600)],
    ["minute", Math.floor((seconds % 3600) / 60)],
    ["second", seconds % 60],
  ] as const;
  const shown = units.filter(([, value]) => value > 0).slice(0, 2);
  const parts = shown.map(([unit, value]) =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value),
  );
  return new Intl.ListFormat(locale, { type: "unit", style: "long" }).format(parts);
}

function accountId(hex: string | null | undefined): string | null {
  const id = hex?.trim().toLowerCase() ?? "";
  return /^[0-9a-f]{64}$/.test(id) ? id : null;
}
