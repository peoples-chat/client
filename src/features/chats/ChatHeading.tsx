// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (conversationTitle,
// conversationHeaderSecondary), drawn as the header of m-chat and m-group-chat
// What an open chat is: its picture, its title and the line under it.
import type { RefObject } from "react";
import { useApp } from "../../app/context";
import type { PresentedChatRow } from "../../backend/backend";
import { useLanguage, useT } from "../../i18n";
import { Icon, Spinner } from "../../ui";
import { compactRetention, type HeaderSecondary } from "../conversation/header";
import { timerLabel } from "../groups/details/rules";
import { ChatAvatar } from "./ChatRow";
import { isDirect, titleOf } from "./preview";

/** Of a direct chat it opens the person's profile. `heading` can be given the focus. */
export function ChatHeading({
  chat,
  heading,
  secondary,
}: {
  chat: PresentedChatRow;
  heading: RefObject<HTMLHeadingElement | null>;
  /** The line under the title. Without one the title stands alone. */
  secondary?: HeaderSecondary;
}) {
  const t = useT();
  const { navigation } = useApp();
  const { peerId } = chat.presentation;
  const title = titleOf(chat, t);
  const avatar = <ChatAvatar chat={chat} size={40} />;
  const line = secondary && <Secondary value={secondary} />;
  if (!isDirect(chat) || !peerId) {
    return (
      <>
        {avatar}
        <div className="chat-pane-names">
          <h2 ref={heading} className="chat-pane-title" tabIndex={-1} data-testid="chat-title">
            {title}
          </h2>
          {line}
        </div>
      </>
    );
  }
  return (
    <h2 ref={heading} className="chat-pane-heading" tabIndex={-1}>
      <button
        type="button"
        className="chat-pane-person"
        aria-haspopup="dialog"
        title={t("profile.open-of", { name: title })}
        data-testid="open-profile"
        onClick={() => navigation.presentProfile(peerId)}
      >
        {avatar}
        <span className="chat-pane-names">
          <span className="chat-pane-title" data-testid="chat-title">
            {title}
          </span>
          {line}
        </span>
      </button>
    </h2>
  );
}

function Secondary({ value }: { value: HeaderSecondary }) {
  const t = useT();
  const { locale } = useLanguage();
  if (value.type === "connecting") {
    return (
      <span className="chat-pane-secondary" data-testid="chat-secondary">
        <Spinner size={12} />
        <span>{t("timeline.connecting")}</span>
      </span>
    );
  }
  if (value.type === "subtitle") {
    // No empty line where there is nothing to say: the title stays in the middle.
    return value.subtitle === null ? null : (
      <span className="chat-pane-secondary" data-testid="chat-secondary">
        {value.subtitle}
      </span>
    );
  }
  const duration = timerLabel(value.seconds);
  const said =
    value.subtitle === null
      ? t("chats.header-disappearing", { duration })
      : t("chats.header-members-disappearing", { members: value.subtitle, duration });
  return (
    <span className="chat-pane-secondary" data-testid="chat-secondary">
      <span className="ui-visually-hidden">{said}</span>
      <span className="chat-pane-secondary-shown" aria-hidden="true">
        {value.subtitle !== null && (
          <>
            <span>{value.subtitle}</span>
            <span>·</span>
          </>
        )}
        <Icon name="timer" size={13} />
        <span data-testid="chat-timer">{compactRetention(value.seconds, locale)}</span>
      </span>
    </span>
  );
}
