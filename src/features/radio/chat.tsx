// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/screens/ChatScreen.tsx (the notice and radioIssueText)
// and src/ui/Composer.tsx (the attachment button on radio). Brian allowed taking the radio code from main (2026-12-03).
// White Noise has no radio.
// What a chat says while no relay can be reached (#1032): the pill of m-chat-radio, and the + that waits. The chat list's
// banner of m-chats-radio is here too: it is said once, over the list, and not again over an open chat (UI spec U23, #427).
import { useEffect, useRef, useState } from "react";
import { useOffline } from "../../app/connectivity";
import type { PresentedChatRow, RadioIssue } from "../../backend/backend";
import { type Translate, useT } from "../../i18n";
import { Icon, IconButton, LiveArt } from "../../ui";
import { type Drawing, drawChain } from "../../ui/art/LiveArt";
import { rolling } from "../../ui/art/cut";
import { titleOf } from "../chats/preview";
import { radioConnected, useRadioLive } from "./live";
import type { ChatRadio } from "./marks";
import "./radio.css";

/** The message goes from hand to hand, from the person at the left to whoever it is for. */
const relaying: Drawing = ({ context, width, height, seconds, colour }) => {
  const count = 4;
  const apart = Math.min(81, (width - 30) / (count - 0.05));
  const night = colour("night");
  drawChain(context, {
    count,
    apart,
    x: (width - (count - 1) * apart) / 2,
    y: height / 2,
    wave: rolling(seconds / 2.6, 0.24),
    colours: [colour("call-bg"), night, night, colour("chat-plum")],
    shadow: false,
  });
  return undefined;
};

/** Fairy lights under the header of a chat that goes by radio. */
export const RadioLights = () => <div className="radio-lights" aria-hidden="true" />;

/** "Internet’s out. Radio’s on!", over the chat list while the internet is down and a radio is connected. */
export function RadioBanner() {
  const t = useT();
  const offline = useOffline();
  const radio = radioConnected(useRadioLive());
  return (
    <div aria-live="polite">
      {offline && radio && (
        <div className="radio-banner" data-testid="radio-banner">
          <h2 className="title-cut">{t("radio.banner-title")}</h2>
          <p>{t("radio.banner-text")}</p>
        </div>
      )}
    </div>
  );
}

/** The chats it was shown in since the app started: once is enough. */
const told = new Set<string>();
const panelMs = 5400;

/**
 * How a message gets there without the internet, over a chat of two that goes by radio. It goes by itself after a moment;
 * the arrow, or a push upwards, puts it away before.
 */
export function RadioPanel({ chat, radio }: { chat: PresentedChatRow; radio: ChatRadio }) {
  const t = useT();
  const id = chat.row.groupIdHex;
  const shows = radio.offline && radio.reach?.reach === "radio";
  const [phase, setPhase] = useState<"away" | "here" | "leaving">("away");
  const from = useRef<number | null>(null);
  useEffect(() => {
    if (!shows) return setPhase("away");
    if (told.has(id)) return;
    setPhase("here");
    const timer = setTimeout(() => setPhase((now) => (now === "here" ? "leaving" : now)), panelMs);
    return () => clearTimeout(timer);
  }, [shows, id]);
  useEffect(() => {
    if (phase !== "leaving") return;
    told.add(id);
    const timer = setTimeout(() => setPhase("away"), 400);
    return () => clearTimeout(timer);
  }, [phase, id]);
  if (phase === "away") return null;
  const name = titleOf(chat, t);
  return (
    <div className="radio-panel-place" data-leaving={phase === "leaving" || undefined}>
      <div
        className="radio-banner radio-panel"
        data-testid="radio-panel"
        onPointerDown={(event) => (from.current = event.clientY)}
        onPointerUp={(event) => {
          if (from.current !== null && event.clientY - from.current < -24) setPhase("leaving");
          from.current = null;
        }}
      >
        <h2 className="title-cut">{t("radio.banner-title")}</h2>
        <p>{t("radio.panel-text", { name })}</p>
        <LiveArt className="radio-panel-people" draw={relaying} />
        <p className="radio-panel-who" aria-hidden="true">
          <span>{t("radio.panel-you")}</span>
          <span>{t("radio.panel-others")}</span>
          <span>{name}</span>
        </p>
        <button type="button" className="radio-panel-away" aria-label={t("radio.panel-away")} data-testid="radio-panel-away" onClick={() => setPhase("leaving")}>
          <Icon name="chevron-up" size={24} />
        </button>
      </div>
    </div>
  );
}

/** At the end of the header while the chat goes by radio: it opens Radio and privacy. */
export function RadioHeaderButton({ onOpen }: { onOpen: () => void }) {
  const t = useT();
  return (
    <IconButton
      icon="radio"
      size={30}
      label={`${t("radio.notice-radio")} ${t("radio.privacy-open")}`}
      data-testid="radio-notice"
      onClick={onOpen}
    />
  );
}

/** Why a chat of two can't go by radio, as the notice says it. */
export function issueText(issue: RadioIssue, name: string, t: Translate): string {
  switch (issue) {
    case "noRadio":
      return t("radio.issue-no-radio");
    case "noContactRadio":
      return t("radio.issue-no-contact-radio", { name });
    case "otherMesh":
      return t("radio.issue-other-mesh", { name });
    case "otherPreset":
      return t("radio.issue-other-preset", { name });
    case "airtimeUsed":
      return t("radio.issue-airtime");
  }
}

/** The pill: messages wait, and why. It opens Radio and privacy. While they go by radio the header's button does. */
export function RadioNotice({ chat, radio, onOpen }: { chat: PresentedChatRow; radio: ChatRadio; onOpen: () => void }) {
  const t = useT();
  if (radio.reach?.reach === "radio") return null;
  const issue = radio.reach?.radioIssue ?? null;
  const text = issue
      ? t("radio.notice-waits-why", { why: issueText(issue, titleOf(chat, t), t) })
      : t("radio.notice-waits");
  return (
    <div className="radio-notice-place">
      <button
        type="button"
        className="radio-notice"
        aria-label={`${text} ${t("radio.privacy-open")}`}
        data-testid="radio-notice"
        onClick={onOpen}
      >
        <Icon name="clock" size={14} />
        <span>{text}</span>
      </button>
    </div>
  );
}

/** The + while the chat goes by radio: attachments wait for the internet. */
export function AttachWaits() {
  const t = useT();
  return <IconButton icon="plus" label={t("radio.attach-waits")} disabled data-testid="attach-waits" />;
}
