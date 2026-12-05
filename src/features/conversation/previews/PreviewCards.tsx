// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/LinkPreviewCard.swift, LinkPreviewCardContent.swift,
// whitenoise-mac/whitenoise-mac/Views/LinkPreviewCard.swift and Views/NostrEventPreviewCard.swift
// The cards above a message's text: the first link's page, and the first public Nostr event it names. Pressing one opens it
// as a link in the text opens, after the same question. The design draws neither: they are made of its quote card.
import { useRef, useState } from "react";
import type { LinkPreview, NostrEventCard } from "../../../backend/backend";
import { useOptionalBackend } from "../../../backend/context";
import { profilePictureSrc } from "../../../backend/people";
import { useT } from "../../../i18n";
import { Avatar, Icon } from "../../../ui";
import { MessageLink } from "../messages/MessageLink";
import { useDisplayLocale } from "../messages/useMarkdown";
import { eventViewerUrl } from "./targets";
import { useLinkPreview, useNostrAuthor, useNostrEvent, useOnScreen } from "./usePreviews";
import "./previews.css";

/** The host its viewer is on, as White Noise names it. */
const viewerHost = "njump.me";

export interface PreviewCardsProps {
  scopeId: string;
  /** The message's web links, in order. */
  links: string[];
  /** The first event it names. */
  reference: string | null;
  /** Whether "Show link previews" is on. */
  enabled: boolean;
  /** Whose posts never draw. In lower case. */
  blocked: ReadonlySet<string>;
}

export function PreviewCards({ scopeId, links, reference, enabled, blocked }: PreviewCardsProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const visible = useOnScreen(anchor);
  const preview = useLinkPreview(enabled ? links : [], visible);
  const event = useNostrEvent(scopeId, enabled ? reference : null, visible, enabled);
  const shownEvent = event && !blocked.has(event.authorIdHex) ? event : null;
  return (
    <>
      <span ref={anchor} className="preview-anchor" aria-hidden="true" />
      {preview && <LinkPreviewCard scopeId={scopeId} preview={preview} />}
      {shownEvent && reference && <NostrCard scopeId={scopeId} reference={reference} card={shownEvent} visible={visible} />}
    </>
  );
}

/** The picture of a card: its place is kept from the start, so the card does not grow when it comes; gone if it fails. */
function CardImage({ scopeId, url }: { scopeId: string; url: string }) {
  const backend = useOptionalBackend();
  const [state, setState] = useState<{ url: string; failed: boolean; loaded: boolean }>({ url, failed: false, loaded: false });
  const current = state.url === url ? state : { url, failed: false, loaded: false };
  const src = backend ? profilePictureSrc(backend, scopeId, url) : null;
  if (src === null || current.failed) return null;
  return (
    <span className="preview-image" data-state={current.loaded ? "loaded" : "loading"} data-testid="preview-image">
      <img
        src={src}
        alt=""
        onLoad={() => setState({ url, failed: false, loaded: true })}
        onError={() => setState({ url, failed: true, loaded: false })}
      />
    </span>
  );
}

export function LinkPreviewCard({ scopeId, preview }: { scopeId: string; preview: LinkPreview }) {
  return (
    <MessageLink url={preview.url} className="preview-card">
      <span className="preview-content" data-testid="link-preview">
        {preview.imageUrl && <CardImage scopeId={scopeId} url={preview.imageUrl} />}
        <span className="preview-text">
          {preview.host && (
            <span className="preview-host" data-testid="link-preview-host">
              <Icon name="link" size={12} />
              {preview.host}
            </span>
          )}
          {preview.title && (
            <span className="preview-title" data-testid="link-preview-title">
              {preview.title}
            </span>
          )}
          {preview.summary && (
            <span className="preview-summary" data-testid="link-preview-summary">
              {preview.summary}
            </span>
          )}
        </span>
      </span>
    </MessageLink>
  );
}

export function NostrCard({
  scopeId,
  reference,
  card,
  visible,
}: {
  scopeId: string;
  reference: string;
  card: NostrEventCard;
  visible: boolean;
}) {
  const t = useT();
  const viewer = eventViewerUrl(reference);
  if (viewer === null) return null;
  const { body } = card;
  const authorLine = <AuthorLine scopeId={scopeId} card={card} visible={visible} />;
  return (
    <MessageLink url={viewer} className="preview-card">
      <span className="preview-content" data-testid="nostr-card" data-kind={body.type}>
        {body.type === "article" && body.imageUrl && <CardImage scopeId={scopeId} url={body.imageUrl} />}
        <span className="preview-text">
          {body.type === "note" && (
            <>
              {authorLine}
              {body.text !== "" && <span className="preview-note">{body.text}</span>}
            </>
          )}
          {body.type === "article" && (
            <>
              {body.title && <span className="preview-title">{body.title}</span>}
              {body.summary && <span className="preview-summary">{body.summary}</span>}
              {authorLine}
            </>
          )}
          {body.type === "other" && (
            <>
              <span className="preview-title">{t("linkPreviews.nostr-event")}</span>
              {authorLine}
            </>
          )}
          <span className="preview-host">
            {viewerHost}
            <Icon name="arrow-up-right" size={12} />
          </span>
        </span>
      </span>
    </MessageLink>
  );
}

/** Avatar, name and date. Until the name is known the line keeps its place; off screen no picture is fetched. */
function AuthorLine({ scopeId, card, visible }: { scopeId: string; card: NostrEventCard; visible: boolean }) {
  const backend = useOptionalBackend();
  const locale = useDisplayLocale();
  const author = useNostrAuthor(card.authorIdHex);
  const picture = visible && author?.pictureUrl && backend ? profilePictureSrc(backend, scopeId, author.pictureUrl) : null;
  const date = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(
    card.createdAt * 1000,
  );
  return (
    <span className="preview-author" data-testid="nostr-card-author">
      <span aria-hidden="true">
        <Avatar name={author?.name ?? ""} publicKey={card.authorIdHex} size={18} src={picture} />
      </span>
      {author?.name && <span className="preview-author-name">{author.name}</span>}
      <span className="preview-date">{date}</span>
    </span>
  );
}
