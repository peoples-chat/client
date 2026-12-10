// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/screens/ChatScreen.tsx (the notice and radioIssueText)
// and src/ui/Composer.tsx (the attachment button on radio). Brian allowed taking the radio code from main (2026-12-03).
// White Noise has no radio.
// What a chat says while no relay can be reached (#1032): the pill of m-chat-radio, and the + that waits. The chat list's
// banner of m-chats-radio is here too: it is said once, over the list, and not again over an open chat (UI spec U23, #427).
import { useOffline } from "../../app/connectivity";
import type { PresentedChatRow, RadioIssue } from "../../backend/backend";
import { type Translate, useT } from "../../i18n";
import { Icon, IconButton } from "../../ui";
import { titleOf } from "../chats/preview";
import { radioConnected, useRadioLive } from "./live";
import type { ChatRadio } from "./marks";
import "./radio.css";

/** "No internet. Radio is on.", over the chat list while the internet is down and a radio is connected. */
export function RadioBanner() {
  const t = useT();
  const offline = useOffline();
  const radio = radioConnected(useRadioLive());
  return (
    <div aria-live="polite">
      {offline && radio && (
        <div className="radio-banner" data-testid="radio-banner">
          <Icon name="radio" size={22} stroke={2.2} />
          <span>
            <b>{t("radio.banner-title")}</b>
            <span>{t("radio.banner-text")}</span>
          </span>
        </div>
      )}
    </div>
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

/** The pill: messages go by radio now, or wait and why. It opens Radio and privacy. */
export function RadioNotice({ chat, radio, onOpen }: { chat: PresentedChatRow; radio: ChatRadio; onOpen: () => void }) {
  const t = useT();
  const onRadio = radio.reach?.reach === "radio";
  const issue = radio.reach?.radioIssue ?? null;
  const text = onRadio
    ? t("radio.notice-radio")
    : issue
      ? t("radio.notice-waits-why", { why: issueText(issue, titleOf(chat, t), t) })
      : t("radio.notice-waits");
  return (
    <div className="radio-notice-place">
      <button
        type="button"
        className={onRadio ? "radio-notice radio-notice-on" : "radio-notice"}
        aria-label={`${text} ${t("radio.privacy-open")}`}
        data-testid="radio-notice"
        onClick={onOpen}
      >
        <Icon name={onRadio ? "radio" : "clock"} size={14} stroke={2.2} />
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
