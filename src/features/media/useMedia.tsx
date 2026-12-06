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
import { MediaAttachments, type MediaPlace } from "./MediaAttachments";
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
  /** For the bubbles' `parts`: in place of a text that is a GIF. */
  text: (row: TimelineMessageRecord) => ReactNode;
  /** The viewer. */
  layer: ReactNode;
}

const nobody: ReadonlySet<string> = new Set();

export function useMedia(options: MediaOptions): Media {
  const { open, scopeId, accountIdHex, groupIdHex, blocked = nobody, showMessage, deleteFlow, forward } = options;
  const [opening, setOpening] = useState<MediaItem | null>(null);
  const intent = useRef(0);
  // Another conversation starts with nothing open, and nothing about to be.
  useEffect(
    () => () => {
      intent.current += 1;
      setOpening(null);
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

  return {
    attachments: (row) => <MediaAttachments row={row} mine={isMine(row, accountIdHex)} place={place} />,
    text: (row) => {
      const gif = remoteGif(row.plaintext);
      return gif && <RemoteGifView key={gif.url} gif={gif} mine={isMine(row, accountIdHex)} />;
    },
    layer: opening && (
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
    ),
  };
}
