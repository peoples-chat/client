import { useEffect, useState } from "react";
import { core, OWN_LINK, type Chat, type Contact, type Core, type Invitation } from "../core";
import { useNavigation, type Navigation } from "../navigation/Navigator";
import { useAppState } from "../state";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { CopyKey } from "../ui/CopyKey";
import { Icon } from "../ui/Icon";
import { firstName, tintFor } from "../ui/people";
import { ScreenHeader } from "../ui/ScreenHeader";
import layout from "../ui/layout.module.css";
import { errorText } from "./shared";
import styles from "./Person.module.css";

/**
 * The profile of the person whose link was opened or whose code was scanned (#189), with Add to
 * contacts and Message. Nothing is sent or saved until the user taps one of them.
 * `contact`: who it is, when a scan has looked them up already.
 */
export function Person({ link, contact }: { link: string; contact?: Contact }) {
  const state = useAppState();
  const navigation = useNavigation();
  const [found, setFound] = useState<Contact | null>(contact ?? null);
  const [unusable, setUnusable] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<"adding" | "messaging" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (contact) return;
    let active = true;
    core.previewInvite(link).then(
      (person) => active && setFound(person),
      (e) => active && setUnusable(errorText(e)),
    );
    return () => {
      active = false;
    };
  }, [link, contact, attempt]);

  async function run(action: "adding" | "messaging", task: () => Promise<unknown>) {
    setBusy(action);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(null);
  }

  function tryAgain() {
    setUnusable(null);
    setAttempt((n) => n + 1);
  }

  return (
    <div className={layout.screen} data-testid="person-screen">
      <ScreenHeader title="Profile" leading="close" onLeading={navigation.back} />
      {found ? (
        <PersonView
          person={personFrom(state, found)}
          busy={busy}
          error={error}
          onAdd={() => void run("adding", () => core.saveContact(link))}
          onMessage={() => void run("messaging", () => messagePerson(core, navigation, link))}
        />
      ) : unusable ? (
        <PersonUnusable
          reason={unusable}
          onOwnProfile={() => navigation.replace({ name: "profile" })}
          onTryAgain={tryAgain}
        />
      ) : (
        <div className={layout.centered} role="status" data-testid="person-loading">
          <p>Looking them up…</p>
        </div>
      )}
    </div>
  );
}

/** Someone the user may add or message, and how the user knows them already. */
export interface KnownPerson {
  contact: Contact;
  /** They are in the user's contacts. */
  saved: boolean;
  /** `chat`: there is a direct chat with them. `invitation`: they sent a message request. */
  open: "chat" | "invitation" | null;
}

/**
 * The person `found` behind a link, as the device knows them. What the device knows comes first:
 * the core keeps it current, and it is there when the relays can't be reached.
 */
export function personFrom(
  { chats, invitations, contacts }: { chats: Chat[]; invitations: Invitation[]; contacts: Contact[] },
  found: Contact,
): KnownPerson {
  const isThem = (contact: Contact) => contact.publicKey === found.publicKey;
  const saved = contacts.find(isThem);
  const chat = chats.find((c) => isThem(c.contact) && (c.state ?? "direct") === "direct");
  const invitation = invitations.find((i) => isThem(i.from));
  return {
    contact: saved ?? chat?.contact ?? invitation?.from ?? found,
    saved: saved !== undefined,
    open: chat ? "chat" : invitation ? "invitation" : null,
  };
}

/**
 * Message: opens the chat with the person, or starts it. It takes the link rather than the saved
 * contact's key, because a personal invitation's token is only in the link (#95).
 */
export async function messagePerson(
  commands: Pick<Core, "addContact">,
  navigation: Pick<Navigation, "reset">,
  link: string,
): Promise<void> {
  const chat = await commands.addContact(link);
  navigation.reset([{ name: "chats" }, { name: "chat", chatId: chat.id }]);
}

interface PersonViewProps {
  person: KnownPerson;
  busy: "adding" | "messaging" | null;
  error: string | null;
  onAdd: () => void;
  onMessage: () => void;
}

export function PersonView({ person, busy, error, onAdd, onMessage }: PersonViewProps) {
  const { contact, saved } = person;
  return (
    <>
      <main className={`${layout.scroll} ${styles.main}`}>
        <Avatar name={contact.name} size={96} tint={tintFor(contact.name)} photo={contact.photo} />
        <h2 className={styles.name} data-testid="person-name">
          {contact.name}
        </h2>
        {saved && (
          <p className={styles.saved} role="status" data-testid="person-saved">
            <Icon name="check" size={18} />
            In your contacts
          </p>
        )}
        <section className={styles.key} aria-labelledby="person-key-title">
          <h3 id="person-key-title" className={styles.keyTitle}>
            Public key
          </h3>
          <p className={styles.keyText} data-testid="person-key">
            {contact.npub}
          </p>
          <div className={styles.keyCopy}>
            <CopyKey npub={contact.npub} testId="person-key-copy" />
          </div>
        </section>
      </main>
      <footer className={styles.footer}>
        {error && (
          <p className={styles.error} role="alert" data-testid="person-error">
            {error}
          </p>
        )}
        <p className={styles.note} data-testid="person-note">
          {messageNote(person)}
        </p>
        <Button onClick={onMessage} disabled={busy !== null} data-testid="person-message">
          {busy === "messaging" ? "Opening the chat…" : "Message"}
        </Button>
        {!saved && (
          <Button variant="secondary" onClick={onAdd} disabled={busy !== null} data-testid="person-add">
            {busy === "adding" ? "Adding…" : "Add to contacts"}
          </Button>
        )}
      </footer>
    </>
  );
}

/** What the person learns from Message and Add to contacts. */
export function messageNote({ contact, saved, open }: KnownPerson): string {
  const first = firstName(contact.name);
  if (open === "chat") return `You have a chat with ${first}.`;
  if (open === "invitation") return `${first} sent you a message request. Message accepts it.`;
  const message = `Message sends ${first} an invitation.`;
  return saved ? message : `${message} Adding them to your contacts tells them nothing.`;
}

/** A link that shows nobody: the user's own, or one that can't be read. */
export function PersonUnusable({
  reason,
  onOwnProfile,
  onTryAgain,
}: {
  reason: string;
  onOwnProfile: () => void;
  onTryAgain: () => void;
}) {
  const own = reason === OWN_LINK;
  return (
    <>
      <div className={layout.centered} role="alert" data-testid={own ? "person-own" : "person-unusable"}>
        <p>{reason}</p>
      </div>
      <footer className={styles.footer}>
        {own ? (
          <Button onClick={onOwnProfile} data-testid="person-own-profile">
            Open your profile
          </Button>
        ) : (
          <Button variant="secondary" onClick={onTryAgain} data-testid="person-try-again">
            Try again
          </Button>
        )}
      </footer>
    </>
  );
}
