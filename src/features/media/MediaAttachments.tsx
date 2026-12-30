// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (MessageMediaAttachmentContent,
// MessageMediaGrid, MessageMediaTile, MessageMediaPlaceholderBackground, MessageVideoAttachmentView). Sizes after m-chat and d-chats.
// The attachments of a message, in its bubble.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type AttachmentSource, tapDemand } from "../../backend/attachments";
import type { TimelineMessageRecord } from "../../backend/backend";
import { useT } from "../../i18n";
import { useLayout } from "../../shell/layout";
import { classes, Icon, Spinner } from "../../ui";
import { DocumentRow } from "./DocumentRow";
import { AttachedGif } from "./Gif";
import { displaySize, durationLabel, gridOf, imageByteLimit, isGalleryItem, type MediaItem, showsDuration, type Size, slotsOf } from "./rules";
import { RetryIcon } from "./RetryIcon";
import { VoiceMessage } from "../voice/VoiceMessage";
import { decodeThumbhash } from "./thumbhash";
import { type PhotoCard, Polaroids } from "./polaroid/Polaroids";
import { card as polaroid } from "./polaroid/pile";
import { useAttachment, useVisible } from "./useAttachment";

export interface MediaPlace {
  scopeId: string;
  groupIdHex: string;
  /** Opens the viewer. */
  open: (item: MediaItem) => void;
  /** The last thing that was pressed opens; what took longer does not open over it. */
  intent: { current: number };
}

/** How wide pictures are: the design's photos. */
const extents = { 1: 236, 2: 280 };
const gifHeight = 188;

export function MediaAttachments({ row, mine, place }: { row: TimelineMessageRecord; mine: boolean; place: MediaPlace }) {
  const t = useT();
  const extent = extents[useLayout().columns];
  const slots = slotsOf(row);
  const album = slots.flatMap((slot) => (slot.type === "item" && isGalleryItem(slot.item) ? [slot.item] : []));
  const [only] = album;
  return (
    <div className="media" data-testid="media">
      {album.length === 1 && only ? (
        <Tile key={only.id} item={only} mine={mine} place={place} size={displaySize(extent, only.reference.dim)} />
      ) : (
        album.length > 1 && <Album items={album} mine={mine} place={place} extent={extent} />
      )}
      {slots.map((slot) => {
        if (slot.type === "rejected") {
          return (
            <span key={slot.id} className="message-note media-rejected" data-testid="media-rejected">
              <Icon name="file" size={16} />
              {t(slot.unsupportedFormat ? "media.unsupported" : "media.unreadable")}
            </span>
          );
        }
        const { item } = slot;
        if (isGalleryItem(item)) return null;
        if (item.isGif) return <Tile key={item.id} item={item} mine={mine} place={place} size={{ width: extent, height: gifHeight }} />;
        if (item.kind === "audio") return <VoiceMessage key={item.id} item={item} mine={mine} place={place} extent={extent} />;
        return <DocumentRow key={item.id} item={item} place={place} extent={extent} />;
      })}
    </div>
  );
}

const picture: Size = { width: polaroid.picture, height: polaroid.picture };

/** The photos of a message that has nothing but photos. Null: it has something else too, and stays a bubble. */
export function photosOf(row: TimelineMessageRecord): MediaItem[] | null {
  const items = slotsOf(row).map((slot) => (slot.type === "item" && isGalleryItem(slot.item) && slot.item.kind === "image" ? slot.item : null));
  return items.length > 0 && items.every((item) => item !== null) ? items : null;
}

export function PhotoPile({
  photos,
  card,
  mine,
  place,
  onLook,
}: {
  photos: MediaItem[];
  card: PhotoCard;
  mine: boolean;
  place: MediaPlace;
  onLook: () => void;
}) {
  const near = useMemo((): MediaPlace => ({ ...place, open: onLook }), [place, onLook]);
  return (
    <Polaroids
      card={card}
      count={photos.length}
      picture={(index) => {
        const item = photos[index];
        return item && <Tile key={item.id} item={item} mine={mine} place={near} size={picture} />;
      }}
    />
  );
}

function Album({ items, mine, place, extent }: { items: MediaItem[]; mine: boolean; place: MediaPlace; extent: number }) {
  const grid = gridOf(items.length, extent);
  return (
    <div className="media-album" style={{ width: grid.width, height: grid.height }} data-testid="album">
      {grid.frames.map(({ x, y, width, height }, index) => {
        const item = items[index];
        return (
          item && (
            <div key={item.id} className="media-album-tile" style={{ left: x, top: y }}>
              <Tile
                item={item}
                mine={mine}
                place={place}
                size={{ width, height }}
                hidden={index === grid.frames.length - 1 ? grid.hidden : 0}
                withDuration={showsDuration(items.length, index)}
              />
            </div>
          )
        );
      })}
    </div>
  );
}

interface TileProps {
  item: MediaItem;
  mine: boolean;
  place: MediaPlace;
  size: Size;
  /** How many more there are, said over this one. */
  hidden?: number;
  withDuration?: boolean;
}

/** Whether the web view can show it. */
async function canShow({ url }: AttachmentSource): Promise<boolean> {
  const image = new Image();
  if (typeof image.decode !== "function") return true;
  image.src = url;
  try {
    await image.decode();
    return true;
  } catch {
    return false;
  }
}

function Tile({ item, mine, place, size, hidden = 0, withDuration = true }: TileProps) {
  const t = useT();
  const [visible, ref] = useVisible();
  const [round, setRound] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const isVideo = item.kind === "video";
  const { reference, target } = item;
  const attachment = useAttachment({
    scopeId: place.scopeId,
    groupIdHex: place.groupIdHex,
    target,
    mediaType: reference.mediaType,
    id: item.id,
    visible,
    byteLimit: isVideo ? null : imageByteLimit,
  });
  const { source, loading, failed, unreadable, noKey, waitsForTap, load, broke } = attachment;

  const press = async () => {
    place.intent.current += 1;
    const pressed = place.intent.current;
    if (item.isGif && source && !failed) {
      setRound((count) => count + 1);
      return;
    }
    // Once more, in case a key came meanwhile: an explicit download also derives what it can (MDK).
    if (noKey) {
      await load("retry");
      return;
    }
    if (isVideo) {
      place.open(item);
      return;
    }
    if (waitsForTap) {
      await load("explicit");
      return;
    }
    const got = await load(tapDemand(failed));
    if (!got || item.isGif) return;
    if (!(await canShow(got))) broke();
    else if (place.intent.current === pressed) place.open(item);
  };

  // A film is not waited for until it is pressed.
  const spins = loading !== null && (loading !== "automatic" || !isVideo);
  let label = t(isVideo ? "media.video" : item.isGif ? "media.gif" : "media.image");
  const length = isVideo ? durationLabel(duration) : null;
  if (length) label = `${label}, ${length}`;
  if (hidden > 0) label = `${label}, ${t("media.more-of", { count: hidden })}`;
  const noKeyText = t(isVideo ? "media.no-key-video" : "media.no-key-photo");
  if (noKey) label = `${label}, ${noKeyText}`;
  else if (!isVideo && waitsForTap) label = `${label}, ${t("media.download")}`;
  else if (failed) label = `${label}, ${t("media.try-again")}`;
  else if (unreadable) label = `${label}, ${t("media.unreadable")}`;
  else if (item.isGif && source) label = `${label}, ${t("media.play-gif")}`;

  let over: ReactNode = null;
  if (hidden > 0) over = <span className="media-hidden">{t("media.hidden", { count: hidden })}</span>;
  else if (spins) {
    over = (
      <span className="media-badge media-round">
        <Spinner size={22} />
      </span>
    );
  } else if (noKey) {
    over = (
      <span className="media-badge media-note" data-testid="media-no-key">
        <Icon name="lock" size={18} />
        {noKeyText}
      </span>
    );
  } else if (isVideo) {
    over = (
      <span className="media-badge media-round media-play">
        <Icon name="play" size={18} />
      </span>
    );
  } else if (failed) {
    over = (
      <span className="media-badge media-pill" data-testid="media-try-again">
        <RetryIcon size={16} />
        {t("media.try-again")}
      </span>
    );
  } else if (unreadable) {
    over = <span className="media-badge media-pill">{t("media.unreadable")}</span>;
  } else if (waitsForTap) {
    over = (
      <span className="media-badge media-round" data-testid="media-download">
        <Icon name="download" size={22} />
      </span>
    );
  }

  return (
    <button
      ref={ref}
      type="button"
      className="media-tile"
      style={{ width: size.width, height: size.height }}
      aria-label={label}
      aria-busy={spins || undefined}
      // Not delivered yet: there is nothing to open.
      disabled={target === null}
      data-kind={item.isGif ? "gif" : item.kind}
      data-state={
        noKey ? "noKey" : failed ? "failed" : unreadable ? "unreadable" : source ? "ready" : spins ? "loading" : waitsForTap ? "tap" : "waiting"
      }
      data-testid="media-tile"
      onClick={() => void press()}
    >
      <Placeholder thumbhash={reference.thumbhash} mine={mine} icon={over ? null : isVideo ? "video" : "picture"} />
      {source && isVideo && <Poster source={source} onDuration={setDuration} />}
      {source && target && !isVideo && item.isGif && (
        <AttachedGif place={{ scopeId: place.scopeId, groupIdHex: place.groupIdHex, target }} source={source} visible={visible} round={round} onError={broke} />
      )}
      {source && !isVideo && !item.isGif && (
        <img className="media-fill" src={source.url} alt="" draggable={false} data-testid="media-image" onError={broke} />
      )}
      {over}
      {length && hidden === 0 && withDuration && <span className="media-corner media-corner-end">{length}</span>}
      {item.isGif && source && !failed && <span className="media-corner">{t("media.gif")}</span>}
    </button>
  );
}

/** The first picture of a film that is kept here. Without one its placeholder stays. */
function Poster({ source, onDuration }: { source: AttachmentSource; onDuration: (seconds: number) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <video
      className={classes("media-fill", !shown && "media-unseen")}
      src={`${source.url}#t=0.001`}
      preload="metadata"
      muted
      playsInline
      tabIndex={-1}
      aria-hidden="true"
      data-testid="media-poster"
      onLoadedMetadata={(event) => onDuration(event.currentTarget.duration)}
      onLoadedData={() => setShown(true)}
    />
  );
}

export function Placeholder({ thumbhash, mine, icon }: { thumbhash: string | null; mine?: boolean; icon: "picture" | "video" | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useMemo(() => (thumbhash ? decodeThumbhash(thumbhash) : null), [thumbhash]);
  useEffect(() => {
    const context = image && canvas.current?.getContext("2d");
    if (context) context.putImageData(new ImageData(image.rgba, image.width, image.height), 0, 0);
  }, [image]);
  return (
    <span className={classes("media-placeholder", mine && "media-placeholder-own")} aria-hidden="true">
      {image ? (
        <canvas ref={canvas} className="media-fill" width={image.width} height={image.height} data-testid="thumbhash" />
      ) : (
        icon && <Icon name={icon} size={22} />
      )}
    </span>
  );
}
