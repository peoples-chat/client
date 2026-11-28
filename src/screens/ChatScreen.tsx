import { useEffect, useState } from "react";
import { core } from "../core";
import type { Contact, RadioIssue, Reach } from "../core/types";
import { useNavigation } from "../navigation/Navigator";
import { canSend, chatEndedText, useAppState } from "../state";
import { Avatar } from "../ui/Avatar";
import { IconButton } from "../ui/Button";
import { Composer } from "../ui/Composer";
import { Icon } from "../ui/Icon";
import { MessageList } from "../ui/MessageList";
import { formatDuration } from "../ui/format";
import { firstName, tintFor } from "../ui/people";
import { ScreenHeader } from "../ui/ScreenHeader";
import layout from "../ui/layout.module.css";
import { errorText, Missing } from "./shared";
import { undeliveredText } from "./undelivered";
import styles from "./ChatScreen.module.css";

/**
 * A direct chat. Calls are in the design but not built yet, so their buttons are disabled.
 * The design's presence line ("Online") and read receipts are not part of the plan.
 *
 * When the internet is down, the header says how the contact can be reached, a notice says what
 * happens to messages and leads to what radio protects, and the composer switches to short text
 * by radio (#48).
 *
 * A chat without messages introduces the contact. Opened right after joining from their invite
 * link (`invited`), it says who invited the user and suggests a first message (#95).
 */
export function ChatScreen({ chatId, invited = false }: { chatId: string; invited?: boolean }) {
  const { chats, invites, radio } = useAppState();
  const navigation = useNavigation();
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const chat = chats.find((c) => c.id === chatId);
  const exists = chat !== undefined;
  const newest = chat?.messages[chat.messages.length - 1]?.id;

  // The user sees the chat, up to its newest message (#124). MDK deletes expired messages only
  // once they are read. Nothing is sent: the read mark stays on this device.
  useEffect(() => {
    if (exists) core.markRead(chatId).catch(() => undefined);
  }, [chatId, newest, exists]);

  if (!chat) return <Missing title="Chat" text="This chat no longer exists." />;
  const name = chat.contact.name;
  const first = firstName(name);
  // Snapshots from before #43 have no reach; their chats were on the internet.
  const reach: Reach = chat.reach ?? "internet";
  // With the switch on, everything goes by radio (#40).
  const byRadio = reach === "radio" || radio.forced;
  const joined = invites.some((invite) => invite.joinedChatId === chatId);
  // A chat that stopped being direct says so; one the contact left takes no more messages (#125).
  const sendable = canSend(chat);
  const ended = chatEndedText(chat, first);
  const suggestions =
    sendable && invited && chat.messages.length === 0 ? [`Hi ${first}, I made it`, "What is the radio part?"] : [];

  async function send(text: string) {
    setError(null);
    try {
      await core.sendMessage(chatId, text);
    } catch (e) {
      setError(errorText(e));
      throw e;
    }
  }

  async function cancel(messageId: string) {
    setError(null);
    try {
      await core.cancelMessage(chatId, messageId);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function sendSuggestion(text: string) {
    setSending(true);
    try {
      await send(text);
    } catch {
      // The screen shows why.
    } finally {
      setSending(false);
    }
  }

  return (
    <div className={layout.screen}>
      <ScreenHeader
        title={name}
        subtitle={!sendable || reach === "internet" ? undefined : <ReachLine reach={reach} />}
        avatar={{ name, tint: tintFor(name), photo: chat.contact.photo }}
        bordered
        onLeading={navigation.back}
        actions={
          <>
            <IconButton label="Start a video call" icon="video" disabled />
            <IconButton label="Start a voice call" icon="phone" disabled />
          </>
        }
      />
      {chat.disappearAfter !== undefined && (
        <p className={styles.disappearing} data-testid="chat-disappearing">
          <Icon name="timer" size={14} strokeWidth={2.2} />
          <span>Messages disappear {formatDuration(chat.disappearAfter)} after they are sent.</span>
        </p>
      )}
      <MessageList
        messages={chat.messages}
        contactName={chat.state === "group" ? undefined : name}
        onCancel={cancel}
        byRadio={byRadio}
        empty={
          <ChatIntro
            contact={chat.contact}
            line={
              invited
                ? `${first} invited you to peoples.chat`
                : joined
                  ? "Joined from your invite. Say hi."
                  : "No messages yet. Say hello."
            }
          />
        }
      />
      {ended && (
        <p className={styles.notice} role="status" data-testid="chat-state-notice">
          <Icon name={sendable ? "help" : "lock"} size={14} strokeWidth={2.2} />
          <span>{ended}</span>
        </p>
      )}
      {sendable && reach === "internet" && radio.forced && (
        <button type="button" className={`${styles.notice} ${styles.radio}`} onClick={() => navigation.push({ name: "radioSettings" })}>
          <Icon name="radio" size={14} strokeWidth={2.2} />
          <span>Testing: every message goes by radio.</span>
        </button>
      )}
      {sendable && reach !== "internet" && (
        <button
          type="button"
          className={`${styles.notice} ${reach === "radio" ? styles.radio : ""}`}
          onClick={() => navigation.push({ name: "radioNotice" })}
        >
          <Icon name={reach === "radio" ? "radio" : "clock"} size={14} strokeWidth={2.2} />
          <span>
            {reach === "radio"
              ? "Internet is down. Messages now go by radio."
              : `Internet is down.${chat.radioIssue ? ` ${radioIssueText(chat.radioIssue, first)}` : ""} Messages wait until it is back.`}
          </span>
        </button>
      )}
      {chat.undelivered && (
        <p className={`${styles.notice} ${styles.undelivered}`} role="status" data-testid="invitation-undelivered">
          <Icon name="info" size={14} strokeWidth={2.2} />
          <span>{undeliveredText(chat.undelivered, first)}</span>
        </p>
      )}
      {error && (
        <p className={layout.error} role="alert">
          {error}
        </p>
      )}
      {suggestions.length > 0 && (
        <div className={styles.suggestions} aria-label="Suggested messages">
          {suggestions.map((text) => (
            <button
              key={text}
              type="button"
              className={styles.suggestion}
              disabled={sending}
              onClick={() => sendSuggestion(text)}
            >
              {text}
            </button>
          ))}
        </div>
      )}
      {sendable && <Composer onSend={send} mode={byRadio ? "radio" : "internet"} longWaits={!radio.forced} />}
    </div>
  );
}

/** The start of a chat without messages: who it is with, and that it is end-to-end encrypted. */
function ChatIntro({ contact, line }: { contact: Contact; line: string }) {
  return (
    <div className={styles.intro}>
      <div className={styles.introPerson}>
        <Avatar name={contact.name} size={76} tint={tintFor(contact.name)} photo={contact.photo} />
        <p className={styles.introName}>{contact.name}</p>
        <p className={styles.introLine}>{line}</p>
      </div>
      <p className={styles.encrypted}>
        <Icon name="lock" size={14} strokeWidth={2.2} />
        Messages in this chat are end-to-end encrypted.
      </p>
    </div>
  );
}

/** Why the chat can't go by radio, as the notice says it (#44). */
function radioIssueText(issue: RadioIssue, first: string): string {
  switch (issue) {
    case "noRadio":
      return "Your radio isn't connected.";
    case "noContactRadio":
      return `${first} hasn't shared a radio.`;
    case "otherMesh":
      return `${first}'s radio runs another mesh.`;
    case "otherPreset":
      return `${first}'s radio uses another preset.`;
    case "notHeard":
      return `${first}'s radio hasn't been heard lately.`;
    case "airtimeUsed":
      return "Your radio has used its airtime for this hour.";
  }
}

/** The header's line under the name, when the contact can't be reached over the internet. */
function ReachLine({ reach }: { reach: "radio" | "unreachable" }) {
  if (reach === "unreachable") return <span>Not reachable</span>;
  return (
    <span className={styles.reachRadio}>
      <Icon name="radio" size={14} strokeWidth={2.2} />
      Reachable by radio
    </span>
  );
}
