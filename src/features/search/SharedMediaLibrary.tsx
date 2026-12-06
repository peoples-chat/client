// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/SharedMediaLibraryView.swift and
// whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (GroupSharedMediaThumbnail), drawn as m-media
// A chat's shared media: pictures and videos by month, voice messages, files, and the links of its messages. A picture or
// film opens in the viewer, which leads to its message; voice, files and links lead to their message; a link also opens,
// after the user said so.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { tapDemand } from "../../backend/attachments";
import { useBackend } from "../../backend/context";
import { useLanguage, useT } from "../../i18n";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  type IconName,
  LoadingState,
  Segments,
  Spinner,
} from "../../ui";
import { chatListTime } from "../chats/relativeTime";
import { openInBrowser } from "../conversation/messages/actions";
import { useConversationWindow } from "../conversation/timeline/useConversationWindow";
import { historyItem } from "../media/gallery";
import { imageByteLimit, type MediaItem } from "../media/rules";
import { useThumbnail } from "../media/thumbnail";
import { useAttachment, useVisible } from "../media/useAttachment";
import { Viewer } from "../media/Viewer";
import { type LibraryActions, type LibraryPlace, useLibraryActions } from "./libraryActions";
import "./search.css";
import {
  type Category,
  categories,
  fileItems,
  type LinkItem,
  monthSections,
  type SharedMediaItem,
  subtitleOf,
  visualItems,
  voiceItems,
} from "./sharedMedia";
import {
  createSharedMediaLibrary,
  type SharedMediaLibraryModel,
  type SharedMediaState,
  VERSION_POLL_MS,
  waitingForFirstLinkScan,
  waitingForFirstPage,
} from "./libraryModel";
import { LINK_SCAN_MESSAGE_LIMIT } from "./sharedMedia";

export interface SharedMediaLibraryProps {
  scopeId: string;
  accountIdHex: string;
  groupIdHex: string;
  /** False in a chat of two. */
  group: boolean;
  /** Brings the conversation to a message: the library goes, as the chat opens there. */
  onGoToMessage: (messageIdHex: string) => void;
  initialCategory?: Category;
}

/** A chat's shared media, read a page at a time while it is shown, and asked every 2 s whether something was added. */
export function useSharedMediaModel(scopeId: string, groupIdHex: string): SharedMediaLibraryModel | null {
  const backend = useBackend();
  const [model, setModel] = useState<SharedMediaLibraryModel | null>(null);
  useEffect(() => {
    const created = createSharedMediaLibrary(backend, scopeId, groupIdHex);
    setModel(created);
    void created.load();
    const poll = setInterval(() => void created.refreshVersion(), VERSION_POLL_MS);
    return () => {
      clearInterval(poll);
      created.dispose();
    };
  }, [backend, scopeId, groupIdHex]);
  return model;
}

/** The library's page. Its header is the one of where it is opened: the details of the group (`DetailsHeader`). */
export function SharedMediaLibrary({
  scopeId,
  accountIdHex,
  groupIdHex,
  group,
  onGoToMessage,
  initialCategory = "media",
}: SharedMediaLibraryProps) {
  const t = useT();
  const model = useSharedMediaModel(scopeId, groupIdHex);
  const place = useMemo(() => ({ scopeId, accountIdHex, groupIdHex, group }), [scopeId, accountIdHex, groupIdHex, group]);
  const [category, setCategory] = useState<Category>(initialCategory);

  useEffect(() => {
    if (category === "links") void model?.loadLinks();
  }, [category, model]);

  return (
    <div className="shared-media" data-testid="shared-media">
      <div className="shared-media-segments">
        <Segments
          label={t("search.media-type")}
          value={category}
          options={categories.map((value) => ({ value, label: t(`search.${value}`) }))}
          onChange={setCategory}
        />
      </div>
      {model ? (
        <Content model={model} category={category} place={place} onGoToMessage={onGoToMessage} />
      ) : (
        <LoadingState />
      )}
    </div>
  );
}

interface ContentProps {
  model: SharedMediaLibraryModel;
  category: Category;
  place: LibraryPlace;
  onGoToMessage: (messageIdHex: string) => void;
}

function Content({ model, category, place, onGoToMessage }: ContentProps) {
  const t = useT();
  const state = useSyncExternalStore(model.subscribe, model.state);
  const refresh = () => {
    void model.load({ force: true });
    if (category === "links") void model.loadLinks({ force: true });
  };
  return (
    <div className="shared-media-body" data-testid={`shared-media-${category}`}>
      {category === "media" && (
        <Media state={state} model={model} place={place} onGoToMessage={onGoToMessage} />
      )}
      {category === "voice" && (
        <Rows state={state} model={model} items={voiceItems(state.items)} kind="voice" onGoToMessage={onGoToMessage} />
      )}
      {category === "files" && (
        <Rows state={state} model={model} items={fileItems(state.items)} kind="files" onGoToMessage={onGoToMessage} />
      )}
      {category === "links" && <Links state={state} model={model} onGoToMessage={onGoToMessage} />}
      {category !== "links" && state.hasNewAttachments && (
        <div className="shared-media-more">
          <Button emphasis="secondary" size="compact" disabled={state.loading} data-testid="shared-media-refresh" onClick={refresh}>
            {t("search.refresh")}
          </Button>
        </div>
      )}
      {category !== "links" && state.didLoad && state.hasMore && (
        <div className="shared-media-more">
          <Button
            emphasis="secondary"
            size="compact"
            disabled={state.loading}
            loading={state.loading}
            data-testid="shared-media-load-more"
            onClick={() => void model.load({ nextPage: true })}
          >
            {t("search.load-more")}
          </Button>
        </div>
      )}
    </div>
  );
}

function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  const t = useT();
  return (
    <div className="shared-media-state" data-testid="shared-media-failed">
      <ErrorState title={t("search.media-unavailable")} message={message} onRetry={onRetry} />
    </div>
  );
}

function Empty({ icon, title }: { icon: IconName; title: string }) {
  return (
    <div className="shared-media-state" data-testid="shared-media-empty">
      <EmptyState icon={icon} title={title} />
    </div>
  );
}

function Media({
  state,
  model,
  place,
  onGoToMessage,
}: {
  state: SharedMediaState;
  model: SharedMediaLibraryModel;
  place: LibraryPlace;
  onGoToMessage: (messageIdHex: string) => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const { scopeId, groupIdHex } = place;
  const all = useMemo(() => visualItems(state.items), [state.items]);
  const viewer = useGalleryViewer({ visual: all, place, onGoToMessage });
  const { visual } = viewer;
  const sections = useMemo(() => monthSections(visual, locale, t), [visual, locale, t]);
  if (waitingForFirstPage(state)) return <LoadingState />;
  if (state.loadError && state.items.length === 0) {
    return <LoadFailed message={t("search.media-load-failed")} onRetry={() => void model.load({ force: true })} />;
  }
  if (visual.length === 0) {
    return (
      <>
        <Empty icon="picture" title={t(state.hasMore ? "search.no-visual-loaded" : "search.no-visual")} />
        {viewer.layer}
      </>
    );
  }
  return (
    <div className="shared-media-months">
      {sections.map((section) => (
        <section key={section.id} aria-label={section.title}>
          <h3 className="shared-media-month">{section.title}</h3>
          <ul className="shared-media-grid">
            {section.items.map((item) => (
              <li key={item.id}>
                <Thumbnail item={item} scopeId={scopeId} groupIdHex={groupIdHex} onOpen={viewer.open} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {viewer.layer}
    </div>
  );
}

/**
 * The viewer over the pictures and films that are loaded, from the one that was tapped. Go to message leaves
 * for the conversation (SharedMediaLibraryView's gallery, GroupDetailsView's sharedMediaGallery). Forward and Delete open
 * their sheets over the library once the viewer is closed. `visual`: those that are not deleted on this device.
 */
export function useGalleryViewer({
  visual: all,
  place,
  onGoToMessage,
}: {
  visual: readonly SharedMediaItem[];
  place: LibraryPlace;
  onGoToMessage: (messageIdHex: string) => void;
}): { open: (item: SharedMediaItem) => void; visual: SharedMediaItem[]; layer: ReactNode } {
  const [opening, setOpening] = useState<MediaItem | null>(null);
  const actions = useLibraryActions(place);
  const { hidden } = actions;
  const visual = useMemo(() => all.filter(({ messageIdHex }) => !hidden.has(messageIdHex)), [all, hidden]);
  // In the library's order, newest first, as White Noise gives the gallery its `visual` items.
  const gallery = useMemo(() => visual.flatMap((item) => historyItem(item.entry) ?? []), [visual]);
  const open = useCallback((item: SharedMediaItem) => setOpening(historyItem(item.entry)), []);
  return {
    open,
    visual,
    layer: (
      <>
        {opening && (
          <GalleryViewer
            key={opening.id}
            place={place}
            opening={opening}
            gallery={gallery}
            actions={actions}
            onGoToMessage={onGoToMessage}
            onClose={() => setOpening(null)}
          />
        )}
        {actions.layer}
      </>
    ),
  };
}

/**
 * The viewer reads the conversation, as White Noise's gallery has the conversation's view model: who sent what is shown,
 * and a caption of a message that is among the newest. Its window is open only while the viewer is.
 */
function GalleryViewer({
  place: { scopeId, groupIdHex },
  opening,
  gallery,
  actions,
  onGoToMessage,
  onClose,
}: {
  place: LibraryPlace;
  opening: MediaItem;
  gallery: readonly MediaItem[];
  actions: LibraryActions;
  onGoToMessage: (messageIdHex: string) => void;
  onClose: () => void;
}) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const { window } = open.state;
  const { hidden } = actions;
  const isHidden = useCallback((item: MediaItem) => hidden.has(item.messageIdHex), [hidden]);
  return (
    <Viewer
      scopeId={scopeId}
      groupIdHex={groupIdHex}
      opening={opening}
      window={window}
      isHidden={isHidden}
      gallery={gallery}
      showMessage={onGoToMessage}
      deleteFlow={actions.deleteFlow(window)}
      forward={actions.forward}
      onClose={onClose}
    />
  );
}

/** What a tile shows. `tooLarge`: over `imageByteLimit`, or not a picture; `idle`: not asked for while off the screen. */
type TileState = "loading" | "shown" | "waiting" | "failed" | "tooLarge" | "idle";

/**
 * A picture's or a film's tile, and a button (GroupSharedMediaThumbnail). A picture is asked for while its tile is on the
 * screen, and again when what may be downloaded by itself changed (the task keyed on `attachmentPolicyRevision`); coming on
 * screen only asks for what may be downloaded automatically, at most `imageByteLimit`, and the picture is kept at the
 * tile's size. A tap on a picture that is not there yet asks for it, and one on a picture that failed is the retry; once it
 * is there the viewer opens on it. A film shows its kind, and a tap opens it in the viewer.
 */
export function Thumbnail({
  item,
  scopeId,
  groupIdHex,
  onOpen,
}: {
  item: SharedMediaItem;
  scopeId: string;
  groupIdHex: string;
  onOpen: (item: SharedMediaItem) => void;
}) {
  const t = useT();
  const image = item.entry.category === "image";
  const { attachment } = item.entry;
  const [visible, ref] = useVisible();
  const target =
    image && attachment.type === "accepted"
      ? {
          messageIdHex: item.entry.messageIdHex,
          sourceMessageIdHex: item.entry.sourceMessageIdHex,
          attachmentIndex: attachment.attachmentIndex,
        }
      : null;
  const picture = useAttachment({
    scopeId,
    groupIdHex,
    target,
    mediaType: item.mediaType,
    id: item.id,
    visible,
    byteLimit: imageByteLimit,
  });
  const small = useThumbnail(picture.source?.url ?? null, imageByteLimit);
  /** A tap asked for the picture: the viewer opens once it is there. */
  const opensWhenShown = useRef(false);
  const name = item.fileName || t("search.attachment");
  const tile: TileState = !image
    ? "waiting"
    : picture.source
      ? small === null
        ? "loading"
        : "shown"
      : picture.loading !== null
        ? "loading"
        : picture.failed
          ? "failed"
          : picture.waitsForTap
            ? "waiting"
            : picture.unreadable
              ? "tooLarge"
              : visible
                ? "loading"
                : "idle";

  useEffect(() => {
    if (picture.failed || picture.unreadable) opensWhenShown.current = false;
    if (tile !== "shown" || !opensWhenShown.current) return;
    opensWhenShown.current = false;
    onOpen(item);
  }, [tile, picture.failed, picture.unreadable, item, onOpen]);

  const video = item.entry.category === "video";
  const icon: IconName = tile === "failed" || (tile === "waiting" && image) ? "download" : "picture";
  const label =
    tile === "failed" ? t("search.retry-thumbnail", { name }) : tile === "waiting" && image ? t("search.load-thumbnail", { name }) : name;
  const press = () => {
    if (!image || tile === "shown") {
      onOpen(item);
      return;
    }
    opensWhenShown.current = true;
    void picture.load(tapDemand(picture.failed));
  };
  return (
    <button
      ref={ref}
      type="button"
      className="shared-media-tile"
      aria-label={label}
      aria-busy={tile === "loading" || undefined}
      data-testid={`shared-media-tile-${item.id}`}
      data-state={tile}
      onClick={press}
    >
      {tile === "shown" && small !== null ? (
        <img
          src={small}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => {
            opensWhenShown.current = false;
            picture.broke();
          }}
        />
      ) : tile === "loading" ? (
        <Spinner />
      ) : video ? null : (
        <Icon name={icon} size={22} />
      )}
      {video && (
        <span className="shared-media-play">
          <Icon name="play" size={18} />
        </span>
      )}
    </button>
  );
}

function useAge() {
  const t = useT();
  const { locale } = useLanguage();
  return (timestamp: number) => chatListTime(timestamp, new Date(), locale, t);
}

function Rows({
  state,
  model,
  items,
  kind,
  onGoToMessage,
}: {
  state: SharedMediaState;
  model: SharedMediaLibraryModel;
  items: SharedMediaItem[];
  kind: "voice" | "files";
  onGoToMessage: (messageIdHex: string) => void;
}) {
  const t = useT();
  const age = useAge();
  if (waitingForFirstPage(state)) return <LoadingState />;
  if (state.loadError && state.items.length === 0) {
    return <LoadFailed message={t("search.media-load-failed")} onRetry={() => void model.load({ force: true })} />;
  }
  if (items.length === 0) {
    const title =
      kind === "voice"
        ? t(state.hasMore ? "search.no-voice-loaded" : "search.no-voice")
        : t(state.hasMore ? "search.no-files-loaded" : "search.no-files");
    return <Empty icon={kind === "voice" ? "mic" : "file"} title={title} />;
  }
  return (
    <ul className="shared-media-rows">
      {items.map((item) => {
        const title = kind === "voice" ? t("search.voice-message") : item.fileName || t("search.attachment");
        return (
          <li key={item.id}>
            <button
              type="button"
              className="shared-media-row"
              aria-label={t("search.go-to-message", { name: title })}
              data-testid={`shared-media-row-${item.id}`}
              onClick={() => onGoToMessage(item.messageIdHex)}
            >
              <span className="shared-media-row-icon">
                <Icon name={kind === "voice" ? "mic" : "file"} size={22} />
              </span>
              <span className="shared-media-row-text">
                <span className="shared-media-row-title">{title}</span>
                <span className="shared-media-row-subtitle">{subtitleOf(item, t, age)}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Links({
  state,
  model,
  onGoToMessage,
}: {
  state: SharedMediaState;
  model: SharedMediaLibraryModel;
  onGoToMessage: (messageIdHex: string) => void;
}) {
  const t = useT();
  const age = useAge();
  const [opening, setOpening] = useState<LinkItem | null>(null);
  if (waitingForFirstLinkScan(state)) return <LoadingState />;
  if (state.linksError && state.links.length === 0) {
    return <LoadFailed message={t("search.links-load-failed")} onRetry={() => void model.loadLinks({ force: true })} />;
  }
  if (state.links.length === 0) return <Empty icon="link" title={t("search.no-links")} />;
  return (
    <>
      <ul className="shared-media-rows">
        {state.links.map((link) => (
          <li key={link.id} className="shared-media-link">
            <button
              type="button"
              className="shared-media-row"
              aria-label={t("search.go-to-message", { name: link.display })}
              data-testid={`shared-media-link-${link.id}`}
              onClick={() => onGoToMessage(link.messageIdHex)}
            >
              <span className="shared-media-row-icon">
                <Icon name="link" size={20} />
              </span>
              <span className="shared-media-row-text">
                <span className="shared-media-row-title shared-media-url">
                  {link.display}
                  {link.internationalizedHost && (
                    <span className="shared-media-idn" role="img" aria-label={t("search.idn-warning")} data-testid="idn-warning">
                      <Icon name="help" size={14} />
                    </span>
                  )}
                </span>
                {link.timelineAt > 0 && <span className="shared-media-row-subtitle">{age(link.timelineAt)}</span>}
              </span>
            </button>
            <IconButton icon="globe" label={t("search.open-link")} data-testid="shared-media-open-link" onClick={() => setOpening(link)} />
          </li>
        ))}
      </ul>
      {state.linksTruncated && (
        <p className="shared-media-note" data-testid="links-truncated">
          {t("search.links-truncated", { count: LINK_SCAN_MESSAGE_LIMIT })}
        </p>
      )}
      {opening && (
        <ConfirmDialog
          title={t("search.open-link-title")}
          message={
            <>
              <span className="shared-media-url">{opening.display}</span>
              {opening.internationalizedHost && (
                <>
                  <br />
                  {t("search.idn-warning")}
                </>
              )}
            </>
          }
          action={{ label: t("search.open-link") }}
          onConfirm={() => void openInBrowser(opening.url)}
          onClose={() => setOpening(null)}
          data-testid="open-link-dialog"
        />
      )}
    </>
  );
}
