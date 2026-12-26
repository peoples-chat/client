// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MediaComposerViews.swift (MediaDraftStrip,
// ComposerAttachmentRemoveButton, VideoPreviewPlayOverlay) and whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift
// (PendingMediaDraftStrip, PendingMediaDraftTile, PendingMediaUploadStatusBadge, RejectedAttachmentTile)
// The draft's attachments above the text: what is in it, what is on its way in, what was refused, and how the upload goes.
import { type CSSProperties, useState } from "react";
import type { SelectedMessageDraftAttachment } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useT } from "../../../i18n";
import { classes, Icon, type IconName, Spinner } from "../../../ui";
import { kindOf, type MediaKind } from "../../media/rules";
import "./attach.css";
import type { AttachModel, AttachState, Rejection, Staging } from "./model";
import { usePreview } from "./preview";
import { rejectionName, rejectionText } from "./rejection";
import { markShape } from "../../voice/Waveform";

const kindIcon: Record<MediaKind, IconName> = {
  image: "picture",
  video: "video",
  audio: "mic",
  document: "file",
  unsupported: "file",
};

export interface TrayProps {
  attachments: readonly SelectedMessageDraftAttachment[];
  state: AttachState;
  model: Pick<AttachModel, "remove" | "dismiss">;
  scopeId: string;
  revision: () => string | null;
}

/** Nothing while the draft has nothing. A message that was sent is in the conversation, with its upload (#1080). */
export function Tray({ attachments, state, model, scopeId, revision }: TrayProps) {
  const t = useT();
  const { staging, rejections } = state;
  if (attachments.length + staging.length + rejections.length === 0) return null;
  const visual = attachments.some(({ mediaType, fileName }) => ["image", "video"].includes(kindOf(mediaType, fileName)));
  return (
    <div className="attach-tray" role="group" aria-label={t("attach.attachments")} aria-busy={staging.length > 0 || undefined} data-testid="attach-tray">
      <ul className={classes("attach-strip", visual && "attach-strip-visual")}>
        {attachments.map((attachment) => (
          <AttachmentTile
            key={attachment.id}
            attachment={attachment}
            scopeId={scopeId}
            revision={revision}
            onRemove={() => void model.remove(attachment.id)}
          />
        ))}
        {staging.map((item) => (
          <StagingTile key={item.id} item={item} onCancel={() => void model.remove(item.id)} />
        ))}
        {rejections.map((item) => (
          <RejectedTile key={item.id} item={item} onDismiss={() => model.dismiss(item.id)} />
        ))}
      </ul>
    </div>
  );
}

function AttachmentTile({
  attachment,
  scopeId,
  revision,
  onRemove,
}: {
  attachment: SelectedMessageDraftAttachment;
  scopeId: string;
  revision: () => string | null;
  onRemove: () => void;
}) {
  const t = useT();
  const backend = useBackend();
  const kind = kindOf(attachment.mediaType, attachment.fileName);
  const preview = usePreview(backend, scopeId, revision, attachment);
  // What cannot be decoded shows its kind's icon, as White Noise's tile does.
  const [broken, setBroken] = useState<string | null>(null);
  const picture = preview !== broken ? preview : null;
  const visual = kind === "image" || kind === "video";
  return (
    <li
      className={classes("attach-tile", visual ? "attach-tile-visual" : "attach-tile-utility")}
      data-testid="attach-tile"
      data-kind={kind}
    >
      {picture ? (
        <img className="attach-picture" src={picture} alt={attachment.fileName} onError={() => setBroken(picture)} />
      ) : kind === "audio" ? (
        <span className="attach-audio" role="img" aria-label={attachment.fileName}>
          <Icon name="mic" size={18} />
          <Waveform samples={attachment.waveformSamples} />
        </span>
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
      <RemoveButton label={t("attach.remove", { name: attachment.fileName })} onMedia={visual && picture !== null} onClick={onRemove} />
    </li>
  );
}

function StagingTile({ item, onCancel }: { item: Staging; onCancel: () => void }) {
  const t = useT();
  // What the Mac's picker is still copying has no name yet (#1078).
  const name = item.copying ? t(item.kind === "video" ? "attach.adding-video" : "attach.adding-image") : rejectionName(item);
  return (
    <li
      className="attach-tile attach-tile-utility attach-tile-staging"
      data-testid="attach-staging"
      data-kind={item.copying ? item.kind : undefined}
      aria-busy="true"
    >
      <span className="attach-file">
        <Spinner />
        <span className="attach-name">{name}</span>
      </span>
      {item.progress !== null && (
        <progress className="attach-tile-progress" max={1} value={item.progress} aria-label={name} />
      )}
      <RemoveButton label={t("attach.remove", { name })} onMedia={false} onClick={onCancel} />
    </li>
  );
}

function RejectedTile({ item, onDismiss }: { item: Rejection; onDismiss: () => void }) {
  const t = useT();
  return (
    <li className="attach-tile attach-tile-utility attach-tile-rejected" data-testid="attach-rejected">
      <span className="attach-file">
        <Icon name={kindIcon[item.kind]} size={18} />
        <span className="attach-name">{rejectionName(item)}</span>
        <span className="attach-reason" role="alert">
          {rejectionText(item)}
        </span>
      </span>
      <RemoveButton label={t("attach.dismiss")} onMedia={false} danger onClick={onDismiss} />
    </li>
  );
}

function RemoveButton({ label, onMedia, danger, onClick }: { label: string; onMedia: boolean; danger?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={classes("attach-remove", onMedia && "attach-remove-on-media", danger && "attach-remove-danger")}
      aria-label={label}
      title={label}
      data-testid="attach-remove"
      onClick={onClick}
    >
      <Icon name="close" size={12} />
    </button>
  );
}

/** The heights the draft has, as bars. */
function Waveform({ samples }: { samples: readonly (number | null)[] }) {
  const bars = samples.length > 0 ? samples : Array.from({ length: 12 }, () => 0.4);
  return (
    <span className="attach-wave" style={{ "--mark": markShape } as CSSProperties} aria-hidden="true">
      {bars.slice(0, 11).map((sample, index) => (
        // The bars do not move, so their place is their key.
        <span key={index} style={{ height: `${Math.round(Math.max(0.08, sample ?? 0) * 100)}%` }} />
      ))}
    </span>
  );
}
