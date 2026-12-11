// SPDX-License-Identifier: AGPL-3.0-only
// The Radio channels filter of the chat list (#510): the connected radio's public channels, one row each with its name and
// last message, drawn as the chat rows of m-chats and d-chats. White Noise has no radio.
import { useEffect, useState } from "react";
import { useApp, useNavigation } from "../../app/context";
import type { RadioChannelMessageView } from "../../backend/backend";
import { type Translate, useLanguage, useT, userFacingError } from "../../i18n";
import { Avatar, classes, EmptyState, ErrorState, LoadingState } from "../../ui";
import { chatListTime } from "../chats/relativeTime";
import { radioChannelId, useRadioChannels } from "./channels";
import "./radio.css";

/** Who wrote a channel message, as their radio names itself; nobody vouches for it. */
export const channelSender = (message: RadioChannelMessageView, t: Translate) =>
  message.sender?.trim() || t("radio.channel-someone");

/** The connected radio's channels. Shown only while a radio is connected. */
export function RadioChannelList({ onOpened }: { onOpened: () => void }) {
  const t = useT();
  const { locale } = useLanguage();
  const { navigation } = useApp();
  const { items } = useNavigation();
  const list = useRadioChannels(true);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  if (list.status === "loading") return <LoadingState />;
  if (list.status === "failed") {
    return <ErrorState title={t("radio.channel-load-failed")} message={userFacingError(list.error)} onRetry={list.retry} />;
  }
  if (list.rows.length === 0) {
    return (
      <div className="chat-empty" data-testid="list-filter-empty-radio">
        <EmptyState icon="radio" title={t("chats.empty-radio")} />
      </div>
    );
  }
  return (
    <div className="chat-scroller" data-testid="radio-channels">
      <ul className="radio-channel-rows" role="list" aria-label={t("chats.filter-radio")}>
        {list.rows.map(({ channel, last }) => {
          const id = radioChannelId(channel.index);
          const selected = items.chats === id;
          return (
            <li key={channel.index} data-id={id}>
              <div className={classes("chat-row", selected && "chat-selected")}>
                <button
                  type="button"
                  className="chat-open"
                  aria-current={selected || undefined}
                  data-testid={`radio-channel-${channel.index}`}
                  onClick={() => {
                    navigation.select(id);
                    onOpened();
                  }}
                >
                  <Avatar name={channel.name} icon="radio" tone="radio" size={48} />
                  <span className="chat-row-text">
                    <span className="chat-row-line">
                      <span className="chat-row-title">{channel.name}</span>
                      <span className="chat-row-space" />
                      {last && (
                        <span className="chat-row-time">
                          {chatListTime(Math.floor(last.keptAtMs / 1000), now, locale, t)}
                        </span>
                      )}
                    </span>
                    <span className="chat-row-line">
                      <span className="chat-row-preview" data-testid="radio-channel-preview">
                        {last ? (
                          <>
                            <b>{last.outgoing ? t("chats.you") : channelSender(last, t)}: </b>
                            {last.text}
                          </>
                        ) : (
                          t("radio.channel-no-messages")
                        )}
                      </span>
                    </span>
                  </span>
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
