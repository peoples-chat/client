// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/StickerViews.swift (StickerImage,
// StickerMessageContent) and EmojiSetViews.swift (EmojiSetImage)
// A sticker's picture, and an emoji set's. Each asks a server the pack's or set's author chose, so a sticker in the timeline
// loads by itself only where the rules allow, and otherwise on a tap.
import { useEffect, useState } from "react";
import type { Sticker, StickerRef } from "../../backend/backend";
import { useT } from "../../i18n";
import { classes, Icon, Spinner } from "../../ui";
import { type Library, type SetPicture, useLibrary } from "./library";
import { loadsAutomatically, stickerDescription } from "./rules";

type Phase = "idle" | "loading" | "waiting" | "failed";

/** One sticker. In a grid it loads at once; in a message `mine` is set and the rules decide. */
export function StickerImage({
  library,
  sticker,
  automatic,
  mine,
  details,
  inert = false,
}: {
  library: Library;
  sticker: StickerRef;
  automatic: boolean;
  mine?: boolean;
  /** In something that is pressed already: no tap of its own. */
  inert?: boolean;
  /** The pack's sticker, for its description; a received one has it once it is loaded. */
  details?: Pick<Sticker, "alt" | "emoji">;
}) {
  const t = useT();
  const known = library.stickerPicture(sticker);
  const [url, setUrl] = useState(known && "url" in known ? known.url : null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [asked, setAsked] = useState(0);
  // A received sticker's alt and emoji come with its picture.
  const [loadedDetails, setLoadedDetails] = useState(details ?? (known && "url" in known ? known.sticker : undefined));
  const { packCoordinate, shortcode, plaintextSha256 } = sticker;

  useEffect(() => {
    let current = true;
    const ref = { packCoordinate, shortcode, plaintextSha256 };
    const cached = library.stickerPicture(ref);
    if (cached && "url" in cached) {
      setUrl(cached.url);
      if (cached.sticker) setLoadedDetails((before) => before ?? cached.sticker);
      return;
    }
    setUrl(null);
    const explicit = asked > 0;
    if (!automatic && !explicit) {
      setPhase("waiting");
      return;
    }
    if (cached && !explicit) {
      setPhase("failed");
      return;
    }
    setPhase("loading");
    void library.loadSticker(ref, explicit).then((loaded) => {
      if (!current) return;
      setUrl(loaded?.url ?? null);
      if (loaded?.sticker) setLoadedDetails((before) => before ?? loaded.sticker);
      setPhase(loaded === null ? "failed" : "idle");
    });
    return () => {
      current = false;
    };
  }, [library, packCoordinate, shortcode, plaintextSha256, automatic, asked]);

  const label = stickerDescription(loadedDetails?.alt, loadedDetails?.emoji, t);
  const inMessage = mine !== undefined;
  if (url !== null) {
    return (
      <img
        className="sticker-picture"
        src={url}
        alt={label}
        draggable={false}
        data-testid="sticker-picture"
        onError={() => {
          library.forgetSticker(sticker);
          setUrl(null);
          setPhase("failed");
        }}
      />
    );
  }
  if ((phase === "waiting" || phase === "failed") && inert) {
    return (
      <span className="sticker-placeholder" role="img" aria-label={label} data-testid="sticker-failed">
        <Icon name={phase === "failed" ? "info" : "sticker"} size={20} />
      </span>
    );
  }
  if (phase === "waiting" || phase === "failed") {
    const text =
      phase === "failed" ? t("emoji.tap-to-retry") : inMessage ? t("emoji.tap-to-load-sticker") : t("emoji.tap-to-load");
    return (
      <button
        type="button"
        className={classes("sticker-placeholder", inMessage && "sticker-placeholder-message", mine && "sticker-placeholder-own")}
        aria-label={`${label}, ${text}`}
        title={t("emoji.load-hint")}
        data-testid={phase === "failed" ? "sticker-retry" : "sticker-load"}
        onClick={(event) => {
          event.stopPropagation();
          setAsked((count) => count + 1);
        }}
      >
        <Icon name={phase === "failed" ? "info" : "sticker"} size={24} />
        <span>{text}</span>
      </button>
    );
  }
  return (
    <span
      className={classes("sticker-placeholder", inMessage && "sticker-placeholder-message", mine && "sticker-placeholder-own")}
      role="img"
      aria-label={label}
      aria-busy={phase === "loading"}
      data-testid="sticker-loading"
    >
      {phase === "loading" && <Spinner size={18} />}
    </span>
  );
}

/** The sticker of a message, at its size. */
export function StickerMessage({
  scopeId,
  sticker,
  mine,
}: {
  scopeId: string;
  sticker: StickerRef;
  mine: boolean;
}) {
  const [library, state] = useLibrary(scopeId);
  useEffect(() => {
    void library.loadPacks();
    library.readSettings();
  }, [library]);
  const installed = state.packs.some((pack) => pack.coordinate === sticker.packCoordinate);
  return (
    <div className="sticker-message" data-testid="sticker-message">
      <StickerImage
        library={library}
        sticker={sticker}
        automatic={loadsAutomatically(mine, installed, state.automaticImages)}
        mine={mine}
      />
    </div>
  );
}

/** One emoji of a set: an installed one read here, or a preview of a set that was opened. A failed preview offers a retry. */
export function SetImage({ library, source, label }: { library: Library; source: SetPicture; label: string }) {
  const t = useT();
  const known = library.setPicture(source);
  const [url, setUrl] = useState(known && "url" in known ? known.url : null);
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState(0);
  const key = JSON.stringify(source);

  useEffect(() => {
    let current = true;
    const picture = JSON.parse(key) as SetPicture;
    setFailed(false);
    void library.loadSetPicture(picture, asked > 0).then((loaded) => {
      if (!current) return;
      setUrl(loaded);
      setFailed(loaded === null);
    });
    return () => {
      current = false;
    };
  }, [library, key, asked]);

  if (url !== null) return <img className="set-picture" src={url} alt={label} draggable={false} data-testid="set-picture" />;
  if (failed && source.type === "preview") {
    return (
      <button
        type="button"
        className="set-picture set-picture-retry"
        aria-label={`${label}, ${t("emoji.try-again")}`}
        data-testid="set-picture-retry"
        onClick={() => setAsked((count) => count + 1)}
      >
        <Icon name="download" size={18} />
      </button>
    );
  }
  return (
    <span className="set-picture" role="img" aria-label={label} data-testid="set-picture-loading">
      {!failed && <Spinner size={16} />}
    </span>
  );
}
