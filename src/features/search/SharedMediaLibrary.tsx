// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/SharedMediaLibraryView.swift and
// whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (GroupSharedMediaThumbnail), drawn as m-media
// A chat's shared media: pictures and videos by month, voice messages, files, and the links of its messages. Voice, files
// and links lead to their message; a link also opens, after the user said so.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { acquireAttachment, AttachmentReadError, type AttachmentDemand, tapDemand } from "../../backend/attachments";
import { useBackend } from "../../backend/context";
import { useLanguage, useT } from "../../i18n";
import {
  BackButton,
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
  groupIdHex: string;
  /** Brings the conversation to a message: the library goes, as the chat opens there. */
  onGoToMessage: (messageIdHex: string) => void;
  /** Back to where it was opened from. Without it there is no back button. */
  onBack?: () => void;
  initialCategory?: Category;
}

export function SharedMediaLibrary({ scopeId, groupIdHex, onGoToMessage, onBack, initialCategory = "media" }: SharedMediaLibraryProps) {
  const t = useT();
  const backend = useBackend();
  const [model, setModel] = useState<SharedMediaLibraryModel | null>(null);
  const [category, setCategory] = useState<Category>(initialCategory);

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

  useEffect(() => {
    if (category === "links") void model?.loadLinks();
  }, [category, model]);

  return (
    <div className="shared-media" data-testid="shared-media">
      <header className="shared-media-header">
        {onBack && <BackButton data-testid="shared-media-back" onClick={onBack} />}
        <h2>{t("search.shared-media")}</h2>
      </header>
      <div className="shared-media-segments">
        <Segments
          label={t("search.media-type")}
          value={category}
          options={categories.map((value) => ({ value, label: t(`search.${value}`) }))}
          onChange={setCategory}
        />
      </div>
      {model ? (
        <Content model={model} category={category} scopeId={scopeId} groupIdHex={groupIdHex} onGoToMessage={onGoToMessage} />
      ) : (
        <LoadingState />
      )}
    </div>
  );
}

interface ContentProps {
  model: SharedMediaLibraryModel;
  category: Category;
  scopeId: string;
  groupIdHex: string;
  onGoToMessage: (messageIdHex: string) => void;
}

function Content({ model, category, scopeId, groupIdHex, onGoToMessage }: ContentProps) {
  const t = useT();
  const state = useSyncExternalStore(model.subscribe, model.state);
  const refresh = () => {
    void model.load({ force: true });
    if (category === "links") void model.loadLinks({ force: true });
  };
  return (
    <div className="shared-media-body" data-testid={`shared-media-${category}`}>
      {category === "media" && <Media state={state} model={model} scopeId={scopeId} groupIdHex={groupIdHex} />}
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

function Media({ state, model, scopeId, groupIdHex }: { state: SharedMediaState; model: SharedMediaLibraryModel; scopeId: string; groupIdHex: string }) {
  const t = useT();
  const { locale } = useLanguage();
  const visual = visualItems(state.items);
  const sections = useMemo(() => monthSections(visual, locale, t), [visual, locale, t]);
  if (waitingForFirstPage(state)) return <LoadingState />;
  if (state.loadError && state.items.length === 0) {
    return <LoadFailed message={t("search.media-load-failed")} onRetry={() => void model.load({ force: true })} />;
  }
  if (visual.length === 0) return <Empty icon="picture" title={t(state.hasMore ? "search.no-visual-loaded" : "search.no-visual")} />;
  return (
    <div className="shared-media-months">
      {sections.map((section) => (
        <section key={section.id} aria-label={section.title}>
          <h3 className="shared-media-month">{section.title}</h3>
          <ul className="shared-media-grid">
            {section.items.map((item) => (
              <li key={item.id}>
                <Thumbnail item={item} scopeId={scopeId} groupIdHex={groupIdHex} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

type Tile =
  | { state: "loading" }
  | { state: "shown"; url: string }
  /** Not downloaded automatically now: it waits for a tap. */
  | { state: "waiting" }
  | { state: "failed" };

/**
 * A picture's tile. Coming on screen only asks for what may be downloaded automatically; a tap asks for it, and a tap on
 * one that failed is the retry. A video shows its kind until it is played in its message.
 */
function Thumbnail({ item, scopeId, groupIdHex }: { item: SharedMediaItem; scopeId: string; groupIdHex: string }) {
  const t = useT();
  const backend = useBackend();
  const image = item.entry.category === "image";
  const [tile, setTile] = useState<Tile>(image ? { state: "loading" } : { state: "waiting" });
  const [demand, setDemand] = useState<AttachmentDemand | null>(image ? "automatic" : null);
  const { attachment } = item.entry;
  const name = item.fileName || t("search.attachment");

  useEffect(() => {
    if (!image || demand === null || attachment.type !== "accepted") return;
    const stop = new AbortController();
    const target = {
      messageIdHex: item.entry.messageIdHex,
      sourceMessageIdHex: item.entry.sourceMessageIdHex,
      attachmentIndex: attachment.attachmentIndex,
    };
    setTile({ state: "loading" });
    acquireAttachment(backend, { scopeId, groupIdHex, target }, item.mediaType, demand, { signal: stop.signal }).then(
      ({ url }) => !stop.signal.aborted && setTile({ state: "shown", url }),
      (error) => {
        if (stop.signal.aborted) return;
        // An automatic ask that is not allowed now waits for a tap; one the user made shows the retry.
        const refused = error instanceof AttachmentReadError && error.code === "unavailable";
        setTile({ state: demand === "automatic" && refused ? "waiting" : "failed" });
      },
    );
    return () => stop.abort();
  }, [backend, scopeId, groupIdHex, item, attachment, image, demand]);

  const video = item.entry.category === "video";
  const icon: IconName = tile.state === "failed" || (tile.state === "waiting" && image) ? "download" : "picture";
  const label =
    tile.state === "failed"
      ? t("search.retry-thumbnail", { name })
      : tile.state === "waiting" && image
        ? t("search.load-thumbnail", { name })
        : name;
  const tappable = image && (tile.state === "waiting" || tile.state === "failed");
  const content = (
    <>
      {tile.state === "shown" ? (
        <img src={tile.url} alt="" />
      ) : tile.state === "loading" ? (
        <Spinner />
      ) : video ? null : (
        <Icon name={icon} size={22} />
      )}
      {video && <span className="shared-media-play"><Icon name="play" size={18} /></span>}
    </>
  );
  return tappable ? (
    <button
      type="button"
      className="shared-media-tile"
      aria-label={label}
      data-testid={`shared-media-tile-${item.id}`}
      data-state={tile.state}
      onClick={() => setDemand(tapDemand(tile.state === "failed"))}
    >
      {content}
    </button>
  ) : (
    <div
      className="shared-media-tile"
      role="img"
      aria-label={label}
      aria-busy={tile.state === "loading" || undefined}
      data-testid={`shared-media-tile-${item.id}`}
      data-state={tile.state}
    >
      {content}
    </div>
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
          onConfirm={() => openInBrowser(opening.url)}
          onClose={() => setOpening(null)}
          data-testid="open-link-dialog"
        />
      )}
    </>
  );
}
