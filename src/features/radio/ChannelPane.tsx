// SPDX-License-Identifier: AGPL-3.0-only
// An open radio channel (#510): its messages, each with the name the sender's radio gives, under a note that stays at the
// top (anyone nearby with the channel reads it; nothing is encrypted to anyone), and a composer that sends text to it.
// Text only: no attachments, reactions or replies, as MeshCore's group text has none. The bubbles and the composer are drawn
// as m-chat's. White Noise has no radio.
import { type FormEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RadioChannelMessageView } from "../../backend/backend";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { PaneHeader } from "../../shell/headers";
import { Avatar, classes, ErrorState, Icon, IconButton, LoadingState } from "../../ui";
import "../conversation/composer/composer.css";
import "../conversation/messages/messages.css";
import { channelSender } from "./ChannelList";
import { useRadioChannel } from "./channels";
import { radioConnected, useRadioLive } from "./live";
import "./radio.css";

const hasScreenKeyboard = () => window.matchMedia?.("(hover: none) and (pointer: coarse)").matches ?? false;

export function RadioChannelPane({ index }: { index: number }) {
  const t = useT();
  const connected = radioConnected(useRadioLive());
  const channel = useRadioChannel(index, connected);
  const title = channel.name ?? t("radio.channel-unnamed", { number: String(index) });
  const end = useRef<HTMLDivElement>(null);
  const count = channel.messages?.length ?? 0;

  // The newest message is in sight, as in a chat.
  useLayoutEffect(() => {
    if (count > 0) end.current?.scrollIntoView?.({ block: "end" });
  }, [count]);

  return (
    <>
      <PaneHeader>
        <h2 className="chat-pane-heading" tabIndex={-1}>
          <span className="chat-pane-person">
            <Avatar name={title} icon="radio" tone="radio" size={40} />
            <span className="chat-pane-names">
              <span className="chat-pane-title" data-testid="chat-title">
                {title}
              </span>
              <span className="chat-pane-secondary">{t("radio.channel-subtitle")}</span>
            </span>
          </span>
        </h2>
      </PaneHeader>
      <p className="radio-channel-note" data-testid="radio-channel-note">
        <Icon name="globe" size={16} stroke={2.2} />
        <span>{t("radio.channel-note")}</span>
      </p>
      <div className="radio-channel-body" data-testid="radio-channel-messages">
        {channel.messages === null ? (
          channel.error ? (
            <ErrorState title={t("radio.channel-load-failed")} message={userFacingError(channel.error)} />
          ) : (
            <LoadingState />
          )
        ) : channel.messages.length === 0 ? (
          <p className="radio-channel-empty">{t("radio.channel-no-messages")}</p>
        ) : (
          <ol className="radio-channel-list" aria-label={title}>
            {channel.messages.map((message, at) => (
              <ChannelMessage key={`${message.keptAtMs}-${at}`} message={message} />
            ))}
          </ol>
        )}
        <div ref={end} />
      </div>
      <ChannelComposer key={index} connected={connected} title={title} send={channel.send} />
    </>
  );
}

function ChannelMessage({ message }: { message: RadioChannelMessageView }) {
  const t = useT();
  const { locale } = useLanguage();
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "numeric" }).format(new Date(message.keptAtMs));
  return (
    <li
      className={classes("message", message.outgoing && "message-own")}
      data-testid={message.outgoing ? "radio-channel-own" : "radio-channel-message"}
    >
      <div className="message-bubble">
        {!message.outgoing && (
          <span className="message-sender message-sender-brick" data-testid="radio-channel-sender">
            {channelSender(message, t)}
          </span>
        )}
        <span className="radio-channel-text">{message.text}</span>
        <span className="message-meta">{time}</span>
      </div>
    </li>
  );
}

function ChannelComposer({
  connected,
  title,
  send,
}: {
  connected: boolean;
  title: string;
  send: (text: string) => Promise<void>;
}) {
  const t = useT();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const canSend = connected && !sending && text.trim() !== "";

  useEffect(() => {
    if (connected) setError(null);
  }, [connected]);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      await send(text);
      setText("");
      field.current?.focus();
    } catch (failure) {
      // The text stays, to be sent again or changed.
      setError(failure);
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
    if (key !== "Enter" || altKey || ctrlKey || shiftKey) return;
    if (!metaKey && hasScreenKeyboard()) return;
    event.preventDefault();
    void submit();
  };

  return (
    <form className="composer" data-testid="radio-channel-composer" onSubmit={(event) => void submit(event)}>
      {!connected ? (
        <p className="composer-notice" role="status" data-testid="radio-channel-offline">
          {t("errors.radio-channel-no-radio")}
        </p>
      ) : (
        error !== null && (
          <p className="composer-notice" role="alert" data-testid="radio-channel-error">
            {userFacingError(error)}
          </p>
        )
      )}
      <div className="composer-row">
        <div className="composer-field">
          <div className="composer-entry">
            <textarea
              ref={field}
              className="composer-text"
              rows={1}
              value={text}
              disabled={!connected}
              placeholder={t("composer.message")}
              aria-label={t("radio.channel-message-to", { name: title })}
              data-testid="radio-channel-text"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKeyDown}
            />
          </div>
        </div>
        <span className="composer-send-radio">
          <IconButton
            icon="arrow-up"
            emphasis="primary"
            type="submit"
            label={t("radio.channel-send")}
            disabled={!canSend}
            loading={sending}
            data-testid="radio-channel-send"
          />
        </span>
      </div>
    </form>
  );
}
