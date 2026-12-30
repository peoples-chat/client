// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: AttachmentGIF.swift (AttachmentGIFPlayback) and
// GiphyRemoteMedia.swift (RemoteGiphyMediaView, GiphyPlaybackLoadState)
// GIFs: attached ones play where they are, those at GIPHY when they were asked for.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type AttachmentPlace, type AttachmentSource, attachmentBytes } from "../../backend/attachments";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Icon, Spinner } from "../../ui";
import { playbackBudget } from "./admission";
import { isPlayable, loadsAutomatically, type RemoteGif, requestedGifs } from "./giphy";
import { RetryIcon } from "./RetryIcon";
import { useAppShown, useReducedMotion, useVisible } from "./useAttachment";

/** Plays bytes that were admitted, while there is room for it. Starting again starts at the first frame. */
function usePlayback(bytes: Uint8Array<ArrayBuffer> | null, eligible: boolean, round: number): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!bytes || !eligible) return;
    let address: string | null = null;
    const giveBack = playbackBudget.acquire(() => {
      address = URL.createObjectURL(new Blob([bytes], { type: "image/gif" }));
      setUrl(address);
    });
    return () => {
      giveBack();
      setUrl(null);
      if (address !== null) URL.revokeObjectURL(address);
    };
  }, [bytes, eligible, round]);
  return url;
}

/** The first picture, which does not move. */
function Still({ url, onError }: { url: string; onError?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const failed = useRef(onError);
  useEffect(() => {
    failed.current = onError;
  });
  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const element = canvas.current;
      if (!element) return;
      element.width = image.naturalWidth;
      element.height = image.naturalHeight;
      element.getContext("2d")?.drawImage(image, 0, 0);
    };
    image.onerror = () => failed.current?.();
    image.src = url;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [url]);
  return <canvas ref={canvas} className="media-fill" data-testid="gif-still" />;
}

interface AttachedGifProps {
  place: AttachmentPlace;
  source: AttachmentSource;
  visible: boolean;
  round: number;
  onError: () => void;
}

/** An attached GIF that is kept here. Whether it plays is the core's to say (core/crates/media/src/gif.rs). */
export function AttachedGif({ place, source, visible, round, onError }: AttachedGifProps) {
  const { commands } = useBackend();
  const { url, reference, byteCount } = source;
  const { scopeId, groupIdHex } = place;
  const { messageIdHex, sourceMessageIdHex, attachmentIndex } = place.target;
  const shown = useAppShown();
  const reduced = useReducedMotion();
  const eligible = shown && !reduced && visible;
  const [read, setRead] = useState<{ url: string; bytes: Uint8Array<ArrayBuffer> | null } | null>(null);
  const known = read?.url === url;
  useEffect(() => {
    if (!eligible || known) return;
    const controller = new AbortController();
    const target = { messageIdHex, sourceMessageIdHex, attachmentIndex };
    unwrap(commands.attachedGifPlays(scopeId, groupIdHex, target, reference))
      .then((plays) => (plays ? attachmentBytes(url, byteCount, controller.signal) : null))
      .then(
        (bytes) => {
          if (!controller.signal.aborted) setRead({ url, bytes });
        },
        // It stays a picture.
        () => {
          if (!controller.signal.aborted) setRead({ url, bytes: null });
        },
      );
    return () => controller.abort();
  }, [commands, scopeId, groupIdHex, messageIdHex, sourceMessageIdHex, attachmentIndex, reference, url, byteCount, eligible, known]);
  const playing = usePlayback(known ? (read?.bytes ?? null) : null, eligible, round);
  return (
    <>
      <Still url={url} onError={onError} />
      {playing !== null && <img className="media-fill" src={playing} alt="" data-testid="gif-playing" />}
    </>
  );
}

type Load =
  | { type: "waiting" | "loading" | "failed" | "unavailable" }
  | { type: "ready"; bytes: Uint8Array<ArrayBuffer>; ratio: number };

/** A GIF at GIPHY, which is not told before the reader asks for it. One's own are. */
export function RemoteGifView({ gif, mine }: { gif: RemoteGif; mine: boolean }) {
  const t = useT();
  const backend = useBackend();
  const [visible, ref] = useVisible();
  const [automatic] = useState(() => mine || loadsAutomatically());
  const [load, setLoad] = useState<Load>({ type: isPlayable(gif) ? "waiting" : "unavailable" });
  const [wanted, setWanted] = useState(() => automatic || requestedGifs.has(gif.url));
  const button = useRef<HTMLButtonElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const pending = load.type === "waiting" || load.type === "loading";

  useEffect(() => {
    if (!visible || !wanted || !pending) return;
    const controller = new AbortController();
    setLoad({ type: "loading" });
    backend.remoteGif(gif.url, controller.signal).then(
      (loaded) => {
        if (controller.signal.aborted) return;
        setLoad(loaded ? { type: "ready", bytes: loaded.bytes, ratio: loaded.width / loaded.height } : { type: "unavailable" });
      },
      () => {
        if (controller.signal.aborted) return;
        setLoad({ type: "failed" });
        setWanted(false);
      },
    );
    return () => controller.abort();
  }, [backend, gif.url, visible, wanted, pending]);

  const shown = useAppShown();
  const reduced = useReducedMotion();
  const eligible = shown && visible;
  const bytes = load.type === "ready" ? load.bytes : null;
  const playing = usePlayback(bytes, eligible && !reduced, 0);
  const still = useStill(bytes);
  const ask = () => {
    // The button goes away, and the focus would with it.
    if (document.activeElement === button.current) container.current?.focus({ preventScroll: true });
    requestedGifs.add(gif.url);
    setLoad({ type: "waiting" });
    setWanted(true);
  };

  let content: ReactNode = null;
  if (load.type === "ready") {
    content = (
      <>
        {still !== null && <Still url={still} />}
        {playing !== null && <img className="media-fill" src={playing} alt="" data-testid="remote-gif-playing" />}
      </>
    );
  } else if (load.type === "unavailable") {
    content = (
      <span className="media-state" data-testid="remote-gif-unavailable">
        <Icon name="picture" size={22} />
        {t("media.gif-unsupported")}
      </span>
    );
  } else if (load.type === "loading" || (wanted && load.type === "waiting")) {
    content = (
      <span className="media-state" role="status" aria-label={t("ui.loading")} data-testid="remote-gif-loading">
        <Spinner size={24} />
      </span>
    );
  } else {
    const failed = load.type === "failed";
    content = (
      <button ref={button} type="button" className="media-state media-load" data-testid="load-gif" onClick={ask}>
        <span className="media-round">
          {failed ? <RetryIcon size={22} /> : <Icon name="play" size={22} />}
        </span>
        {t(failed ? "ui.retry" : "media.load-gif")}
      </button>
    );
  }
  return (
    <div
      ref={(element) => {
        container.current = element;
        ref(element);
      }}
      className="media-remote"
      role="group"
      aria-label={t("media.gif-from-giphy")}
      tabIndex={-1}
      data-testid="remote-gif"
    >
      <div className="media-remote-picture" style={{ aspectRatio: load.type === "ready" ? load.ratio : 4 / 3 }}>
        {content}
      </div>
      <span className="media-credit">
        {gif.attribution === null ? t("media.via-giphy") : t("media.via-giphy-by", { name: gif.attribution })}
      </span>
    </div>
  );
}

function useStill(bytes: Uint8Array<ArrayBuffer> | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!bytes) return;
    const address = URL.createObjectURL(new Blob([bytes], { type: "image/gif" }));
    setUrl(address);
    return () => {
      setUrl(null);
      URL.revokeObjectURL(address);
    };
  }, [bytes]);
  return url;
}
