import { useState, type FormEvent } from "react";
import { core, type Chat, type Contact } from "../core";
import { useNavigation } from "../navigation/Navigator";
import { canScanQrCodes } from "../platform";
import { useAppState } from "../state";
import { SearchField } from "../ui/fields";
import { tintFor } from "../ui/people";
import { ActionRow, ContactRow, SectionTitle } from "../ui/rows";
import { ScreenHeader } from "../ui/ScreenHeader";
import layout from "../ui/layout.module.css";
import { errorText } from "./shared";
import styles from "./NewChat.module.css";

/**
 * The people to pick from, by name: everyone with a chat, and the contacts saved without a direct
 * one (#189).
 */
export function contactRows(chats: Chat[], saved: Contact[]): { contact: Contact; chatId?: string }[] {
  const direct = chats.filter((chat) => (chat.state ?? "direct") === "direct");
  const withChat = new Set(direct.map((chat) => chat.contact.publicKey));
  return [
    ...chats.map((chat) => ({ contact: chat.contact, chatId: chat.id })),
    ...saved.filter((contact) => !withChat.has(contact.publicKey)).map((contact) => ({ contact })),
  ].sort((a, b) => a.contact.name.localeCompare(b.contact.name));
}

/**
 * Start a chat: paste an invite link or type a Nostr address (`name@domain`, #173), scan a QR
 * code, or pick a contact. Groups are in the design but not built yet, so they are disabled.
 */
export function NewChat() {
  const { chats, contacts: saved } = useAppState();
  const navigation = useNavigation();
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasLink = link.trim().length > 0;
  const contacts = contactRows(chats, saved);

  function startFromLink(event?: FormEvent) {
    event?.preventDefault();
    if (hasLink) void start(() => core.addContact(link));
  }

  async function start(open: () => Promise<Chat>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const chat = await open();
      navigation.replace({ name: "chat", chatId: chat.id });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <div className={layout.screen}>
      <ScreenHeader title="New chat" leading="close" onLeading={navigation.back} />
      <form onSubmit={startFromLink}>
        <SearchField
          label="Invite link"
          placeholder="Invite link or name@domain"
          value={link}
          onChange={(event) => {
            setLink(event.target.value);
            setError(null);
          }}
          enterKeyHint="go"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </form>
      {error && (
        <p className={layout.error} role="alert">
          {error}
        </p>
      )}
      <main className={layout.scroll}>
        {hasLink && (
          <ActionRow icon="link" label="Start a chat from this link" accent disabled={busy} onClick={() => startFromLink()} />
        )}
        <ActionRow icon="group" label="New group" accent disabled />
        <ActionRow
          icon="qr"
          label="Scan a QR code"
          accent
          disabled={!canScanQrCodes}
          testId="new-chat-scan"
          onClick={() => navigation.push({ name: "scan" })}
        />
        <ActionRow icon="link" label="Share my invite link" accent onClick={() => navigation.push({ name: "profile" })} />
        {contacts.length > 0 && (
          <>
            <SectionTitle>Contacts</SectionTitle>
            <ul className={styles.contacts} data-testid="new-chat-contacts">
              {contacts.map(({ contact, chatId }) => (
                <li key={chatId ?? contact.publicKey}>
                  <ContactRow
                    name={contact.name}
                    tint={tintFor(contact.name)}
                    photo={contact.photo}
                    onClick={() =>
                      chatId
                        ? navigation.replace({ name: "chat", chatId })
                        : void start(() => core.messageContact(contact.publicKey))
                    }
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </main>
    </div>
  );
}
