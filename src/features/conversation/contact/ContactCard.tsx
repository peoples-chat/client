// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/share/
// UserShare.kt (UserMessageBubble: the reader's own name and picture of the person, the card opens their profile)
// A person shared in a chat, drawn as a card in the bubble: their photo and name, and Message, as the design asks (P16).
import { usePersonAvatarSrc } from "../../../backend/avatars";
import { useBackend } from "../../../backend/context";
import { profilePictureSrc } from "../../../backend/people";
import { useT } from "../../../i18n";
import { Avatar, Icon, Spinner } from "../../../ui";
import { noDistinction, personLines, profileName, usableName } from "../../people/identity";
import type { Person } from "../../people/usePeople";
import { nicknameOf, useNicknames } from "../../profile/nicknames";
import { useProfile } from "../../profile/useProfile";
import { publicKeyOf } from "../messages/bech32";
import "./contact.css";

export interface ContactCardProps {
  npub: string;
  scopeId: string;
  /** The reader: their own card offers no chat with themselves. */
  ownAccountIdHex: string | null;
  /** Whom a chat is being opened with, if anybody. */
  starting: string | null;
  onOpen: (npub: string) => void;
  /** Without it, Message is not offered (as in a conversation that is only read). */
  onMessage?: (person: Person) => void;
}

export function ContactCard({ npub, scopeId, ownAccountIdHex, starting, onOpen, onMessage }: ContactCardProps) {
  const t = useT();
  const backend = useBackend();
  useNicknames();
  const id = publicKeyOf(npub) ?? "";
  const { state } = useProfile(npub);
  const person = state.status === "ready" ? state.data : null;
  // The reader's own name for them, else what they published; a key only when there is neither (UserMessageBubble).
  const name = nicknameOf(id) ?? profileName(person?.profile) ?? usableName(person?.displayName);
  const { title } = personLines(name, npub);
  const seen = usePersonAvatarSrc(scopeId, id);
  const src = person?.pictureUrl ? profilePictureSrc(backend, scopeId, person.pictureUrl) : seen;
  const isSelf = ownAccountIdHex !== null && ownAccountIdHex.toLowerCase() === id;
  const busy = starting === id;
  return (
    <div className="contact-card" data-testid="contact-card">
      <button
        type="button"
        className="contact-card-person"
        aria-label={t("attach.contact-open", { name: title })}
        data-testid="contact-card-open"
        onClick={() => onOpen(npub)}
      >
        {name === null && !src ? (
          // A key that names nobody yet gets a neutral figure: initials of "npub1" would read as a name.
          <span className="contact-card-figure" aria-hidden="true">
            <Icon name="user" size={22} />
          </span>
        ) : (
          <Avatar name={title} publicKey={id} size={44} src={src} />
        )}
        <span className="contact-card-text">
          <span className="contact-card-name" data-testid="contact-card-name">
            {title}
          </span>
          <span className="contact-card-kind">{t("attach.contact-kind")}</span>
        </span>
      </button>
      {onMessage && !isSelf && (
        <button
          type="button"
          className="contact-card-message"
          aria-busy={busy || undefined}
          aria-label={t("attach.contact-message", { name: title })}
          data-testid="contact-card-message"
          onClick={() =>
            !busy &&
            onMessage({
              accountIdHex: id,
              npub,
              memberRef: npub,
              name,
              pictureUrl: person?.pictureUrl ?? null,
              distinction: noDistinction,
            })
          }
        >
          {busy ? <Spinner /> : <Icon name="message" size={18} />}
          <span>{t("profile.message")}</span>
        </button>
      )}
    </div>
  );
}
