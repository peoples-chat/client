// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: TranscriptMediaSheet.swift,
// TranscriptHistoryGalleryView.swift, MediaViewerPresentation.swift and MessageBubble.swift (MessageMediaFullscreenGalleryView,
// MessageMediaFullscreenImagePage, MessageMediaFullscreenVideoPage) and MessageMediaFullscreenGalleryChrome.swift. Drawn as
// m-media-viewer and s-m-media-viewer-save (5.2.31): the bar and the More menu are the design's (#989). Forward is
// whitenoise-android's MediaViewer.kt and MediaViewerMessageActions.kt (the whole message; the viewer closes), and so is
// Save to phone into the photo library (MediaViewer.kt's onSave, MediaStoreSave.kt).
// One picture or film on the whole screen, and the others of the chat beside it.
import { type KeyboardEvent, type ReactNode, type Ref, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { keptAttachment, tapDemand } from "../../backend/attachments";
import type { TimelineMessageRecord } from "../../backend/backend";
import type { ConversationState } from "../../backend/conversation";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { useLanguage, useT } from "../../i18n";
import { useLayout } from "../../shell/layout";
import { usePhoneSystem } from "../lock/phoneSystem";
import { Button, classes, ConfirmDialog, Dialog, Icon, IconButton, LoadingState, Menu, Spinner, toasts } from "../../ui";
import { canForward } from "../conversation/forward/rules";
import { messageBody } from "../conversation/messages/sanitize";
import { nameOf } from "../conversation/messages/rules";
import { dayLabel } from "../conversation/timeline/days";
import { reportShare, saveToPhone } from "../share/shareOut";
import { useShareCapability } from "../share/useShareCapability";
import { saveMedia } from "./DocumentRow";
import { aroundOf, createHistory, pendingItems, windowItems } from "./gallery";
import { Placeholder } from "./MediaAttachments";
import { useMessageOf } from "./messageLookup";
import { RetryIcon } from "./RetryIcon";
import { imageByteLimit, type MediaItem, pageDemand } from "./rules";
import { useAppShown, useAttachment } from "./useAttachment";
import { ZoomImage, type ZoomHandle } from "./ZoomImage";

export interface ViewerProps {
  scopeId: string;
  groupIdHex: string;
  opening: MediaItem;
  /** The conversation's, without what is hidden. */
  window: ConversationState | null;
  /** What the user hid, or somebody who is blocked sent: it is not in the history either. */
  isHidden: (item: MediaItem) => boolean;
  showMessage: (messageIdHex: string) => void;
  onClose: () => void;
  /**
   * What is paged through, when it is not the conversation's: the shared media library's pictures and films, as far as
   * it loaded them (SharedMediaLibraryView's MessageMediaGallery). The history of the chat is not read then.
   */
  gallery?: readonly MediaItem[];
  /**
   * The delete flow for the message, loaded or looked up by its id, when it may be deleted: it opens the delete sheet once
   * the viewer is closed. Without it, or with `null`, the viewer has no Delete.
   */
  deleteFlow?: (row: TimelineMessageRecord) => (() => void) | null;
  /**
   * Opens the forward sheet for the whole message, once the viewer is closed (MediaViewer.kt: Forward dismisses the viewer).
   * Without it the viewer has no Forward; nor for a message that cannot be forwarded.
   */
  forward?: (row: TimelineMessageRecord) => void;
}

const panStep = 60;

export function Viewer({
  scopeId,
  groupIdHex,
  opening,
  window: conversation,
  isHidden,
  showMessage,
  onClose,
  gallery,
  deleteFlow,
  forward,
}: ViewerProps) {
  const t = useT();
  const { locale } = useLanguage();
  const backend = useBackend();
  const isDesktop = useLayout().columns > 1;
  const [selectedId, setSelectedId] = useState(opening.id);
  const [hasPaged, setHasPaged] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [zoomed, setZoomed] = useState(false);
  /** The page whose picture or film is there, so that it can be saved. */
  const [prepared, setPrepared] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const zoom = useRef<ZoomHandle>(null);

  const history = useMemo(() => createHistory(backend, scopeId, groupIdHex), [backend, scopeId, groupIdHex]);
  const past = useSyncExternalStore(history.subscribe, history.state);
  const shown = useAppShown();
  const fixed = gallery !== undefined;
  useEffect(() => {
    if (!fixed) void history.load(aroundOf(opening));
  }, [history, fixed]);

  const messages = conversation?.messages;
  const fromWindow = useMemo(() => windowItems(messages ?? []), [messages]);
  // The core's pictures and films, and what is not sent yet after them. Until the core answered, the window's.
  const items = useMemo(() => {
    if (gallery) return gallery.filter((item) => !isHidden(item));
    const sent = past.items ?? fromWindow.filter(({ target }) => target !== null);
    return [...sent, ...pendingItems(fromWindow)].filter((item) => !isHidden(item));
  }, [gallery, fromWindow, past.items, isHidden]);

  const index = items.findIndex(({ id }) => id === selectedId);
  const item = items[index];
  // What was read is checked again when the window changes: something can be gone, or new. It is read around what is shown.
  const around = aroundOf(item) ?? aroundOf(opening);
  const revision = conversation && `${conversation.revision.generation} ${conversation.revision.sequence}`;
  useEffect(() => {
    if (shown && !fixed) void history.validate(around);
  }, [history, revision, selectedId, shown, fixed]);
  useBackendEvent("messagesExpired", () => {
    if (!fixed) void history.validate(around);
  });
  const inWindow = fromWindow.some(({ id }) => id === selectedId);
  const [lastInWindow, setLastInWindow] = useState(opening.id);
  useEffect(() => {
    if (inWindow) setLastInWindow(selectedId);
  }, [inWindow, selectedId]);

  const select = (id: string) => {
    if (id === selectedId) return;
    setSelectedId(id);
    setHasPaged(true);
    setChrome(true);
    setZoomed(false);
    setPrepared(null);
  };

  // What is shown is gone. In the history it may only not be known, or be looked for.
  const isMissing = item === undefined;
  const isUnknown = isMissing && past.failed && !inWindow;
  const fallback = items.some(({ id }) => id === lastInWindow) && lastInWindow !== selectedId ? lastInWindow : null;
  useEffect(() => {
    if (!isMissing || isUnknown || past.loading) return;
    if (fallback !== null) select(fallback);
    else onClose();
  }, [isMissing, isUnknown, past.loading, fallback]);

  const previous = items[index - 1];
  const next = items[index + 1];
  const page = (direction: "previous" | "next") => {
    const target = direction === "previous" ? previous : next;
    if (target && !zoomed) select(target.id);
  };

  // Save, "Save to phone" on a phone (m-media-viewer): into the photo library, as White Noise Android's viewer saves to the
  // gallery (#1063). Refused, or a file the library does not take, it goes to the share sheet, where the system's Save Image
  // and Save to Files are (TranscriptMediaSheet's Share, as White Noise iOS saves).
  const phoneSystem = usePhoneSystem();
  const capability = useShareCapability();
  const toPhone = phoneSystem !== null && capability.share;
  const save = async () => {
    if (!item?.target || saving) return;
    setSaving(true);
    try {
      if (toPhone) {
        const result = await saveToPhone(backend, { scopeId, groupIdHex, target: item.target });
        if (result.type === "saved") {
          toasts.success({ title: t(phoneSystem === "android" ? "media.saved-to-gallery" : "media.saved-to-photos") });
        } else reportShare(result);
        return;
      }
      // Still there, and still to be seen.
      const source = await keptAttachment(backend, { scopeId, groupIdHex, target: item.target }, item.reference.mediaType);
      if (!source) setProblem(t("media.unavailable"));
      // Saving waits for the folder's dialog; Save stays busy until it is done, so a second save cannot start.
      else await saveMedia(source, item, t);
    } catch {
      setProblem(t("media.unreadable"));
    } finally {
      setSaving(false);
    }
  };

  // The message of what is shown, looked up by its id when it is not among the loaded ones.
  const loadedRow = messages?.find(({ timeline }) => timeline.messageIdHex === item?.messageIdHex)?.timeline;
  const message = useMessageOf(scopeId, groupIdHex, item, loadedRow, revision);
  const row = message !== null && message.messageIdHex === item?.messageIdHex ? message : null;
  // Delete: the delete sheet, over the chat or the library once the viewer is closed.
  const startDelete = row ? (deleteFlow?.(row) ?? null) : null;
  // Forward: the whole message, as White Noise forwards it, never one picture of an album.
  const canForwardRow = forward !== undefined && row !== null && canForward(row);

  // What the More menu once offered happens by itself: newer ones are read when there are, older ones when the oldest is shown.
  const hasOlder = past.older !== null;
  useEffect(() => {
    if (!fixed && index === 0 && hasOlder && !past.loading && !past.failed) void history.loadOlder(around);
  }, [fixed, history, index, hasOlder, past.loading, past.failed]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    // A film's own controls take the arrows.
    if (event.target instanceof HTMLVideoElement) return;
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [panStep, 0],
      ArrowRight: [-panStep, 0],
      ArrowUp: [0, panStep],
      ArrowDown: [0, -panStep],
    };
    const step = steps[event.key];
    if (step && zoom.current?.pan(...step)) event.preventDefault();
    else if (event.key === "ArrowLeft") page("previous");
    else if (event.key === "ArrowRight") page("next");
    else if (event.key === "+" || event.key === "=") zoom.current?.zoomBy(1);
    else if (event.key === "-") zoom.current?.zoomBy(-1);
  };

  // More holds only Go to message (5.2.31); zooming is the picture's own, with a pinch, a double press or + and -.
  const menu = item ? [{ id: "message" as const, label: t("media.go-to-message") }] : [];
  const goToMessage = () => {
    if (!item) return;
    onClose();
    showMessage(item.messageIdHex);
  };

  const caption = loadedRow ? messageBody(loadedRow.plaintext) : "";
  const time =
    item && new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(item.at * 1000);
  const title = item ? nameOf(item.sender, conversation?.identities ?? new Map(), t) : "";

  let content: ReactNode;
  if (isUnknown) {
    content = (
      <div className="viewer-state" role="alert" data-testid="viewer-failed">
        <p>{t("media.history-failed")}</p>
        <Button size="compact" loading={past.loading} data-testid="viewer-retry" onClick={() => void history.load(around)}>
          {t("ui.retry")}
        </Button>
        <Button size="compact" emphasis="secondary" onClick={onClose}>
          {t("media.close")}
        </Button>
      </div>
    );
  } else if (!item) content = <LoadingState />;
  else {
    const shared = {
      item,
      scopeId,
      groupIdHex,
      openedByPress: pageDemand(item.id, opening.id, hasPaged) === "explicit",
      onPrepared: () => setPrepared(item.id),
      onGone: () => setPrepared(null),
      onTap: () => setChrome((on) => !on),
    };
    content =
      item.kind === "video" ? (
        <VideoPage key={item.id} {...shared} />
      ) : (
        <ImagePage
          key={item.id}
          {...shared}
          zoom={zoom}
          onZoomed={setZoomed}
          onDismiss={onClose}
          onPage={page}
        />
      );
  }

  const checked = hasOlder && past.checked > 0 && items.length === fromWindow.length ? past.checked : null;
  return (
    <Dialog title={t("media.viewer")} onClose={onClose} data-testid="viewer">
      <div className={classes("viewer", !chrome && "viewer-bare")} tabIndex={-1} data-autofocus="true" onKeyDown={onKeyDown}>
        <header className="viewer-bar viewer-header">
          <IconButton icon="close" label={t("media.close")} data-testid="viewer-close" onClick={onClose} />
          <div className="viewer-heading">
            <span className="viewer-title" data-testid="viewer-title">
              {title}
            </span>
            {item && (
              <span className="viewer-subtitle" data-testid="viewer-time">
                {t("media.at", { day: dayLabel(item.at * 1000, Date.now(), locale, t), time: time ?? "" })}
              </span>
            )}
          </div>
          <span className="ui-visually-hidden" role="status" data-testid="viewer-page">
            {item && items.length > 1 ? t("media.page-of", { page: index + 1, total: items.length }) : ""}
          </span>
          {menu.length > 0 && (
            <Menu label={t("media.more")} items={menu} onSelect={goToMessage} data-testid="viewer-more" />
          )}
        </header>
        <div className="viewer-main">
          {content}
          {isDesktop && !zoomed && (
            <>
              {previous && (
                <span className="viewer-bar viewer-side viewer-previous">
                  <IconButton icon="chevron-left" label={t("media.previous")} data-testid="viewer-previous" onClick={() => page("previous")} />
                </span>
              )}
              {next && (
                <span className="viewer-bar viewer-side viewer-next">
                  <IconButton icon="chevron-right" label={t("media.next")} data-testid="viewer-next" onClick={() => page("next")} />
                </span>
              )}
            </>
          )}
        </div>
        <footer className="viewer-bar viewer-footer">
          {past.failed && !isUnknown ? (
            <div className="viewer-note" role="status" data-testid="viewer-history-failed">
              {t("media.history-failed")}
              <button type="button" onClick={() => void history.load(around)}>
                {t("ui.retry")}
              </button>
            </div>
          ) : (
            checked !== null && (
              <div className="viewer-note" data-testid="viewer-checked">
                {t("media.checked", { checked })}
              </div>
            )
          )}
          {caption && (
            <p className="viewer-caption" data-testid="viewer-caption">
              {caption}
            </p>
          )}
          <div className="viewer-actions">
            {!isDesktop && items.length > 1 && (
              <span className="ui-visually-hidden">
                <button type="button" disabled={!previous || zoomed} onClick={() => page("previous")}>
                  {t("media.previous")}
                </button>
                <button type="button" disabled={!next || zoomed} onClick={() => page("next")}>
                  {t("media.next")}
                </button>
              </span>
            )}
            {canForwardRow && (
              <IconButton
                icon="forward"
                label={t("forward.forward")}
                popup="dialog"
                data-testid="viewer-forward"
                onClick={() => {
                  onClose();
                  forward(row);
                }}
              />
            )}
            <IconButton
              icon="download"
              label={t(phoneSystem !== null ? "media.save-to-phone" : "media.save")}
              disabled={!item || prepared !== item.id}
              loading={saving}
              data-testid="viewer-save"
              onClick={() => void save()}
            />
            {startDelete && (
              <IconButton
                icon="trash"
                label={t("messageActions.delete")}
                popup="dialog"
                data-testid="viewer-delete"
                onClick={() => {
                  onClose();
                  startDelete();
                }}
              />
            )}
          </div>
        </footer>
      </div>
      {problem !== null && (
        <ConfirmDialog
          title={t("media.unavailable")}
          message={problem === t("media.unavailable") ? undefined : problem}
          cancelLabel={t("media.ok")}
          onClose={() => setProblem(null)}
          data-testid="viewer-problem"
        />
      )}
    </Dialog>
  );
}

interface PageProps {
  item: MediaItem;
  scopeId: string;
  groupIdHex: string;
  openedByPress: boolean;
  onPrepared: () => void;
  onGone: () => void;
  onTap: () => void;
}

/** Loads what the page is for: what was pressed is asked for, what one pages to only looked at. */
function usePage({ item, scopeId, groupIdHex, openedByPress, onGone }: PageProps, byteLimit: number | null) {
  const attachment = useAttachment({
    scopeId,
    groupIdHex,
    target: item.target,
    mediaType: item.reference.mediaType,
    id: item.id,
    visible: !openedByPress,
    byteLimit,
  });
  const { load, broke } = attachment;
  useEffect(() => {
    if (openedByPress) void load("explicit");
    // Only when the page is opened.
  }, [load]);
  return {
    ...attachment,
    press: () => void load(tapDemand(attachment.failed)),
    broke: () => {
      onGone();
      broke();
    },
  };
}

function Unreadable() {
  const t = useT();
  return (
    <p className="viewer-state" role="alert" data-testid="viewer-unreadable">
      <Icon name="info" size={22} />
      {t("media.unreadable")}
    </p>
  );
}

function RetryButton({ onPress }: { onPress: () => void }) {
  const t = useT();
  return (
    <button type="button" className="viewer-button" data-testid="viewer-retry" onClick={onPress}>
      <RetryIcon size={20} />
      {t("ui.retry")}
    </button>
  );
}

function ImagePage(
  props: PageProps & {
    zoom: Ref<ZoomHandle>;
    onZoomed: (zoomed: boolean) => void;
    onDismiss: () => void;
    onPage: (direction: "previous" | "next") => void;
  },
) {
  const t = useT();
  const { item, onPrepared, onTap, zoom, onZoomed, onDismiss, onPage } = props;
  const { source, loading, failed, unreadable, waitsForTap, press } = usePage(props, imageByteLimit);
  const [couldNotShow, setCouldNotShow] = useState(false);
  const url = source?.url ?? null;
  useEffect(() => {
    if (url !== null) onPrepared();
  }, [url]);

  if (couldNotShow || unreadable) return <Unreadable />;
  if (url !== null) {
    return (
      <ZoomImage
        ref={zoom}
        url={url}
        onTap={onTap}
        onZoomed={onZoomed}
        onDismiss={onDismiss}
        onPage={onPage}
        onError={() => setCouldNotShow(true)}
      />
    );
  }
  return (
    <div className="viewer-state">
      <span className="viewer-preview">
        <Placeholder thumbhash={item.reference.thumbhash} icon={null} />
      </span>
      {failed ? (
        <RetryButton onPress={press} />
      ) : waitsForTap ? (
        <button type="button" className="viewer-button" data-testid="viewer-download" onClick={press}>
          <Icon name="download" size={20} />
          {t("media.download")}
        </button>
      ) : loading === "automatic" ? (
        // It can wait long; a press goes ahead.
        <button type="button" className="viewer-button" aria-label={t("media.download")} data-testid="viewer-loading" onClick={press}>
          <Spinner size={24} />
        </button>
      ) : (
        <span role="status" aria-label={t("ui.loading")} data-testid="viewer-loading">
          <Spinner size={28} />
        </span>
      )}
    </div>
  );
}

function VideoPage(props: PageProps) {
  const t = useT();
  const { item, openedByPress, onPrepared, onTap } = props;
  const { source, loading, failed, unreadable, load, broke } = usePage(props, null);
  const [plays, setPlays] = useState(openedByPress);
  const video = useRef<HTMLVideoElement>(null);
  const url = source?.url ?? null;
  useEffect(() => {
    if (url !== null) onPrepared();
  }, [url]);
  useEffect(() => {
    // Refused without a press, as when one paged here: its controls are there.
    if (plays && url !== null) void video.current?.play()?.catch(() => {});
  }, [plays, url]);

  if (unreadable) return <Unreadable />;
  if (url !== null) {
    return (
      <video
        ref={video}
        className="viewer-video"
        src={url}
        controls
        playsInline
        aria-label={t("media.video")}
        data-testid="viewer-video"
        onClick={onTap}
        onEnded={(event) => {
          event.currentTarget.currentTime = 0;
        }}
        onError={broke}
      />
    );
  }
  const asked = loading !== null && loading !== "automatic";
  return (
    <div className="viewer-state">
      <span className="viewer-preview">
        <Placeholder thumbhash={item.reference.thumbhash} icon={null} />
      </span>
      {asked ? (
        <span role="status" aria-label={t("ui.loading")} data-testid="viewer-loading">
          <Spinner size={28} />
        </span>
      ) : failed ? (
        <RetryButton
          onPress={() => {
            setPlays(true);
            void load("retry");
          }}
        />
      ) : (
        <button
          type="button"
          className="media-round viewer-play"
          aria-label={t("media.play-video")}
          data-testid="viewer-play"
          onClick={() => {
            setPlays(true);
            void load("explicit");
          }}
        >
          <Icon name="play" size={32} />
        </button>
      )}
    </div>
  );
}
