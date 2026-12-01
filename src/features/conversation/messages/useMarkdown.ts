// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MarkdownTimestampRefresh.swift
// The Markdown of a message for now, for this language and for the names that are known.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ConversationIdentity, MarkdownDocument } from "../../../backend/backend";
import { useLanguage, useT } from "../../../i18n";
import { useNicknames } from "../../profile/nicknames";
import { currentDevice, subscribeDevice } from "./device";
import { buildMarkdown, type BuildContext, type BuiltMarkdown } from "./markdown";
import { mentionNames } from "./rules";
import { displayLocale, nextRefresh } from "./timestamps";

type Identities = ReadonlyMap<string, ConversationIdentity>;

const useDevice = () => useSyncExternalStore(subscribeDevice, currentDevice);

/** The component also shows again when the device's time zone changes, or its clock of 12 or 24 hours. */
export function useDisplayLocale(): string {
  const { locale } = useLanguage();
  const device = useDevice();
  return useMemo(() => displayLocale(locale, device.language || locale), [locale, device]);
}

export function useMarkdown(
  document: MarkdownDocument,
  identities: Identities,
): BuiltMarkdown & { context: BuildContext } {
  const t = useT();
  const locale = useDisplayLocale();
  const device = useDevice();
  const nicknames = useNicknames();
  const [now, setNow] = useState(() => Date.now());
  const context = useMemo(
    (): BuildContext => ({ now, locale, mentionName: mentionNames(identities), imageLabel: t("messages.image") }),
    // The device: moments are written in its time zone. The nicknames: people who are mentioned have them.
    [now, locale, device, identities, nicknames, t],
  );
  const built = useMemo(() => buildMarkdown(document, context), [document, context]);

  const { relativeSeconds, hasMoments } = built;
  useEffect(() => {
    if (!hasMoments) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      clearTimeout(timer);
      // Nobody sees it; it is written anew on coming back.
      if (window.document.visibilityState === "hidden") return;
      const wait = nextRefresh(relativeSeconds, Date.now());
      if (wait !== null) timer = setTimeout(() => setNow(Date.now()), wait);
    };
    const changed = () => {
      if (window.document.visibilityState === "visible") setNow(Date.now());
      run();
    };
    run();
    window.document.addEventListener("visibilitychange", changed);
    window.addEventListener("focus", changed);
    return () => {
      clearTimeout(timer);
      window.document.removeEventListener("visibilitychange", changed);
      window.removeEventListener("focus", changed);
    };
  }, [relativeSeconds, hasMoments]);

  return { ...built, context };
}
