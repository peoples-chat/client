// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: TranscriptMediaSession.swift (TranscriptMediaTarget)
// and MessageBubble.swift (what is drawn in place of a GIPHY message's text)
// The media of an open conversation, for the screen. See docs/media.md.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TimelineMessageRecord } from "../../backend/backend";
import { hiddenMessages } from "../conversation/actions/hiddenMessages";
import { isMine } from "../conversation/messages/rules";
import type { OpenConversation } from "../conversation/timeline/useConversationWindow";
import { RemoteGifView } from "./Gif";
import { remoteGif } from "./giphy";
import { MediaAttachments, type MediaPlace, PhotoPile, photosOf } from "./MediaAttachments";
import { Look } from "./polaroid/Look";
import type { PhotoCard } from "./polaroid/Polaroids";
import "./media.css";
import type { MediaItem } from "./rules";
import { Viewer } from "./Viewer";

export interface MediaOptions {
  /** As the timeline gets it: without what is hidden. */
  open: OpenConversation;
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
  /** The people the account blocked, in lower case. */
  blocked?: ReadonlySet<string>;
  /** As `timeline.showMessage`. */
  showMessage: (messageIdHex: string) => void;
  /** As `acting.deleteFlow`: the viewer's Delete. Without it the viewer has none. */
  deleteFlow?: (row: TimelineMessageRecord) => (() => void) | null;
  /** As `acting.forwardMessage`: the viewer's Forward. Without it the viewer has none. */
  forward?: (row: TimelineMessageRecord) => void;
}

export interface Media {
  /** For the bubbles' `parts`. */
  attachments: (row: TimelineMessageRecord) => ReactNode;
  /** For the messages' `parts`: photos, which need no bubble. */
  photos: (row: TimelineMessageRecord, card: PhotoCard) => ReactNode;
  /** For the bubbles' `parts`: in place of a text that is a GIF. */
  text: (row: TimelineMessageRecord) => ReactNode;
  /** The viewer, or a photo seen from close by. */
  layer: ReactNode;
}

const nobody: ReadonlySet<string> = new Set();

export function useMedia(options: MediaOptions): Media {
  const { open, scopeId, accountIdHex, groupIdHex, blocked = nobody, showMessage, deleteFlow, forward } = options;
  const [opening, setOpening] = useState<MediaItem | null>(null);
  /** The message whose photos are looked at, and those photos. */
  const [looking, setLooking] = useState<{ id: string; messageIdHex: string; photos: MediaItem[] } | null>(null);
  const intent = useRef(0);
  // Another conversation starts with nothing open, and nothing about to be.
  useEffect(
    () => () => {
      intent.current += 1;
      setOpening(null);
      setLooking(null);
    },
    [scopeId, groupIdHex],
  );
  const place = useMemo((): MediaPlace => ({ scopeId, groupIdHex, open: setOpening, intent }), [scopeId, groupIdHex]);

  const shown = open.state.window;
  const isHidden = useCallback(
    (item: MediaItem) =>
      blocked.has(item.sender.toLowerCase()) || hiddenMessages(accountIdHex, groupIdHex).has(item.messageIdHex),
    [blocked, accountIdHex, groupIdHex],
  );

  const lookedAt = looking && shown?.messages.find(({ timeline }) => timeline.messageIdHex === looking.messageIdHex)?.timeline;
  const [first] = looking?.photos ?? [];

  return {
    photos: (row, card) => {
      const photos = photosOf(row);
      return (
        photos && (
          <PhotoPile
            photos={photos}
            card={card}
            mine={isMine(row, accountIdHex)}
            place={place}
            onLook={() => setLooking({ id: card.id, messageIdHex: row.messageIdHex, photos })}
          />
        )
      );
    },
    attachments: (row) => <MediaAttachments row={row} mine={isMine(row, accountIdHex)} place={place} />,
    text: (row) => {
      const gif = remoteGif(row.plaintext);
      return gif && <RemoteGifView key={gif.url} gif={gif} mine={isMine(row, accountIdHex)} />;
    },
    layer: opening ? (
      <Viewer
        key={opening.id}
        scopeId={scopeId}
        groupIdHex={groupIdHex}
        opening={opening}
        window={shown}
        isHidden={isHidden}
        showMessage={showMessage}
        deleteFlow={deleteFlow}
        forward={forward}
        onClose={() => setOpening(null)}
      />
    ) : (
      looking && (
        <Look
          key={looking.id}
          id={looking.id}
          count={looking.photos.length}
          gone={!lookedAt || lookedAt.deleted || (first !== undefined && isHidden(first))}
          onOpen={(index) => {
            setLooking(null);
            setOpening(looking.photos[index] ?? null);
          }}
          onClose={() => setLooking(null)}
        />
      )
    ),
  };
}
