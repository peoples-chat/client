// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (the pending media bubble that
// `stage` parks: `mediaProjections.setPending`, with the byte progress of `uploadProgress`) and whitenoise-mac/whitenoise-mac/
// Views/ComposerViews.swift (PendingMediaDraftTile, PendingMediaUploadStatusBadge: a tile's picture, and how its upload goes)
// The attachments of a media message on its way (#1080), in its bubble: the pictures this device has, and over each how it goes.
import { useEffect, useState } from "react";
import type { OutgoingRow } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useT } from "../../../i18n";
import { classes, Icon, type IconName, Spinner } from "../../../ui";
import { kindOf, type MediaKind } from "../../media/rules";
import { type PhotoCard, Polaroids } from "../../media/polaroid/Polaroids";
import "./attach.css";
import { readOutgoingPicture, rememberedPicture } from "./preview";

const kindIcon: Record<MediaKind, IconName> = {
  image: "picture",
  video: "video",
  audio: "mic",
  document: "file",
  unsupported: "file",
};

/** A media message on its way, as its row in the window has it (conversation/outgoing.rs). */
export interface OnTheWay {
  row: OutgoingRow;
  /** Its send failed: it waits for Retry or Discard. */
  failed: boolean;
}

/** How far its upload is, from 0 to 1; undefined while that is not known. */
const progressOf = ({ row }: OnTheWay) => (row.progress === null || row.progress === undefined ? undefined : row.progress / 1000);

export function OutgoingAttachments({ outgoing, scopeId }: { outgoing: OnTheWay; scopeId: string }) {
  const t = useT();
  const { row, failed } = outgoing;
  const sending = !failed;
  const state = failed ? "failed" : "sending";
  const visual = row.attachments.some(({ mediaType, fileName }) => ["image", "video"].includes(kindOf(mediaType, fileName)));
  return (
    <div
      className="outgoing-media"
      role="group"
      aria-label={t(sending ? "attach.outgoing-sending" : "attach.outgoing-failed")}
      aria-busy={sending || undefined}
      data-testid="outgoing-media"
      data-state={state}
    >
      <ul className={classes("outgoing-strip", visual && "outgoing-strip-visual")}>
        {row.attachments.map((attachment, index) => (
          <OutgoingTile key={attachment.id} outgoing={outgoing} index={index} scopeId={scopeId} />
        ))}
      </ul>
      {sending && !row.handingOver && (
        // Without a value while MDK does not say how far: an upload of several attachments.
        <progress
          className="attach-tile-progress outgoing-progress"
          max={1}
          value={progressOf(outgoing)}
          aria-label={t("attach.outgoing-sending")}
          data-testid="outgoing-progress"
        />
      )}
    </div>
  );
}

/** Photos on their way are polaroids already, as they will be when they are sent. Null: there is something else too. */
export function outgoingPhotos({ attachments }: OutgoingRow): boolean {
  return (
    attachments.length > 0 &&
    attachments.every(({ mediaType, fileName }) => kindOf(mediaType, fileName) === "image" && !/gif$/i.test(mediaType))
  );
}

export function OutgoingPolaroids({ outgoing, scopeId, card }: { outgoing: OnTheWay; scopeId: string; card: PhotoCard }) {
  const t = useT();
  const { row, failed } = outgoing;
  const sending = !failed;
  return (
    <div
      role="group"
      aria-label={t(sending ? "attach.outgoing-sending" : "attach.outgoing-failed")}
      aria-busy={sending || undefined}
      data-testid="outgoing-media"
      data-state={failed ? "failed" : "sending"}
    >
      <Polaroids
        card={card}
        count={row.attachments.length}
        picture={(index, shown) => (
          <>
            <ul className="outgoing-photo">
              <OutgoingTile outgoing={outgoing} index={index} scopeId={scopeId} />
            </ul>
            {shown && sending && !row.handingOver && (
              <progress
                className="attach-tile-progress"
                max={1}
                value={progressOf(outgoing)}
                aria-label={t("attach.outgoing-sending")}
                data-testid="outgoing-progress"
              />
            )}
          </>
        )}
      />
    </div>
  );
}

function OutgoingTile({ outgoing, index, scopeId }: { outgoing: OnTheWay; index: number; scopeId: string }) {
  const attachment = outgoing.row.attachments[index];
  const kind = attachment ? kindOf(attachment.mediaType, attachment.fileName) : "unsupported";
  const picture = usePicture(outgoing, index, scopeId, kind === "image");
  const [broken, setBroken] = useState<string | null>(null);
  if (!attachment) return null;
  const shown = picture !== broken ? picture : null;
  const visual = kind === "image" || kind === "video";
  const { failed } = outgoing;
  return (
    <li
      className={classes("attach-tile", visual ? "attach-tile-visual" : "attach-tile-utility", "outgoing-tile")}
      data-testid="outgoing-tile"
      data-kind={kind}
    >
      {shown ? (
        <img className="attach-picture" src={shown} alt={attachment.fileName} onError={() => setBroken(shown)} />
      ) : (
        <span className="attach-file" role={visual ? "img" : undefined} aria-label={visual ? attachment.fileName : undefined}>
          <Icon name={kindIcon[kind]} size={visual ? 24 : 20} />
          {!visual && <span className="attach-name">{attachment.fileName}</span>}
        </span>
      )}
      {kind === "video" && (
        <span className="attach-play" aria-hidden="true">
          <Icon name="play" size={18} />
        </span>
      )}
      <span className={classes("outgoing-status", failed && "outgoing-status-failed")} aria-hidden="true" data-testid="outgoing-status">
        {failed ? <Icon name="info" size={14} /> : <Spinner />}
      </span>
    </li>
  );
}

/** The picture of an image: the one the tray read, or the outbox's copy. Null until it is there, and for what is no picture. */
function usePicture({ row }: OnTheWay, index: number, scopeId: string, isImage: boolean): string | null {
  const backend = useBackend();
  const [url, setUrl] = useState<string | null>(null);
  const attachment = row.attachments[index];
  // The outbox has its copy once its files are handed over, until it is sent: until then only the tray's picture is there.
  const answered = !row.handingOver;
  useEffect(() => {
    if (!isImage || !attachment) return;
    let current = true;
    let made: string | null = null;
    const show = (blob: Blob | null) => {
      if (!current || blob === null) return;
      made = URL.createObjectURL(blob);
      setUrl(made);
    };
    const kept = rememberedPicture(scopeId, attachment.id);
    if (kept) show(kept);
    else if (answered) readOutgoingPicture(backend, scopeId, row.id, index, attachment).then(show, () => undefined);
    return () => {
      current = false;
      if (made) URL.revokeObjectURL(made);
    };
    // A message's attachments never change; `answered` is asked again when the back end has the copy.
  }, [backend, scopeId, row.id, index, isImage, answered]);
  return url;
}
