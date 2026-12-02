// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/StickerViews.swift (StickerPickerSheet,
// StickerGrid, StickerEgressDisclosure, StickerPackBrowserView, StickerPackRow, StickerPackDetailView)
// Stickers: the installed packs to send from, and the browser to find, add, share and remove packs.
import { useEffect, useState } from "react";
import type { StickerPack, Sticker } from "../../backend/backend";
import { useT, userFacingError } from "../../i18n";
import { Button, ConfirmDialog, EmptyState, IconButton, ListRow, LoadingState, SearchField, SectionHeading, Sheet, Spinner, TextField, toasts } from "../../ui";
import { classes } from "../../ui";
import { personName } from "../chats/text";
import { npubOf } from "../conversation/messages/bech32";
import { Discover, useDiscovery } from "./Discover";
import { type Library, useLibrary } from "./library";
import { StickerImage } from "./Pictures";
import { lookupInput, packDescription, packSummary, packTitle, stickerDescription } from "./rules";

function Egress() {
  const t = useT();
  return <p className="browser-note">{t("emoji.sticker-egress")}</p>;
}

function StickerGrid({ library, stickers, onSelect }: { library: Library; stickers: readonly Sticker[]; onSelect?: (sticker: Sticker) => void }) {
  const t = useT();
  return (
    <div className="sticker-grid" data-testid="sticker-grid">
      {stickers.map((sticker) => {
        // Inside a button that sends it, a picture that failed is no button of its own.
        const image = <StickerImage library={library} sticker={sticker} automatic details={sticker} inert={onSelect !== undefined} />;
        return onSelect ? (
          <button
            key={sticker.shortcode}
            type="button"
            className="sticker-cell"
            aria-label={stickerDescription(sticker.alt, sticker.emoji, t)}
            title={t("emoji.sticker-sends")}
            data-testid="sticker-cell"
            onClick={() => onSelect(sticker)}
          >
            {image}
          </button>
        ) : (
          <div key={sticker.shortcode} className="sticker-cell">
            {image}
          </div>
        );
      })}
    </div>
  );
}

/** The tray's stickers: the installed packs as tabs over a grid. A press sends one. */
export function StickerPicker({
  scopeId,
  onSend,
  onBrowse,
}: {
  scopeId: string;
  onSend: (sticker: Sticker) => void;
  onBrowse: () => void;
}) {
  const t = useT();
  const [library, state] = useLibrary(scopeId);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    void library.loadPacks().then(() => library.syncPacks().catch(() => undefined));
  }, [library]);

  // Packs that come with the first sync are waited for, so that "No Stickers" does not flash.
  if (!state.packsLoaded || (state.packs.length === 0 && state.syncingPacks)) {
    return (
      <div className="sticker-picker" data-testid="sticker-picker-loading">
        <LoadingState />
      </div>
    );
  }
  const pack = state.packs.find(({ coordinate }) => coordinate === selected) ?? state.packs[0];
  if (!pack) {
    return (
      <div className="sticker-picker" data-testid="sticker-picker-empty">
        <EmptyState
          icon="sticker"
          title={t("emoji.no-stickers")}
          action={
            <Button size="compact" data-testid="browse-packs" onClick={onBrowse}>
              {t("emoji.browse-packs")}
            </Button>
          }
        >
          {t("emoji.no-stickers-hint")}
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="sticker-picker" data-testid="sticker-picker">
      <div className="sticker-tabs">
        {state.packs.length > 1 && (
          <div className="sticker-tab-list" role="tablist" aria-label={t("emoji.pack-tabs")}>
            {state.packs.map((one) => {
              const cover = one.cover ?? one.stickers[0];
              const on = one.coordinate === pack.coordinate;
              return (
                <button
                  key={one.coordinate}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  aria-label={packTitle(one, t)}
                  className={classes("sticker-tab", on && "sticker-tab-on")}
                  data-testid="sticker-pack-tab"
                  onClick={() => setSelected(one.coordinate)}
                >
                  {cover ? <StickerImage library={library} sticker={cover} automatic details={cover} inert /> : null}
                </button>
              );
            })}
          </div>
        )}
        <IconButton icon="plus" label={t("emoji.sticker-packs")} popup="dialog" data-testid="open-sticker-packs" onClick={onBrowse} />
      </div>
      <div className="sticker-pack-body" role="tabpanel" aria-label={packTitle(pack, t)}>
        <h3 className="emoji-section-title">{packTitle(pack, t)}</h3>
        <StickerGrid library={library} stickers={pack.stickers} onSelect={onSend} />
        <Egress />
      </div>
    </div>
  );
}

export function StickerPacksBrowser({ scopeId, onClose }: { scopeId: string; onClose: () => void }) {
  const t = useT();
  const [library, state] = useLibrary(scopeId);
  const [opened, setOpened] = useState<StickerPack | null>(null);
  const [link, setLink] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const found = useDiscovery(
    (force) => library.syncPacks(force),
    (search) => library.discoverPacks(search),
  );
  useEffect(() => void library.loadPacks(), [library]);

  if (opened) return <StickerPackDetail library={library} pack={opened} onBack={() => setOpened(null)} onClose={onClose} />;

  const lookUp = async () => {
    const input = lookupInput(link);
    if (input === null || lookingUp) return;
    setLookingUp(true);
    try {
      setOpened(await library.lookUpPack(input));
      setLink("");
    } catch (failure) {
      setError(userFacingError(failure));
    } finally {
      setLookingUp(false);
    }
  };
  const installed = new Set(state.packs.map(({ coordinate }) => coordinate));
  const discovered = found.items.filter(({ coordinate }) => !installed.has(coordinate));
  const row = (pack: StickerPack, removable: boolean) => {
    const opens = (
      <ListRow
        key={pack.coordinate}
        icon="sticker"
        label={packTitle(pack, t)}
        subtitle={packSummary(pack, t)}
        chevron
        data-testid="sticker-pack-row"
        onClick={() => setOpened(pack)}
      />
    );
    if (!removable) return opens;
    return (
      <div key={pack.coordinate} className="browser-row">
        {opens}
        <IconButton
          icon="trash"
          emphasis="danger-text"
          label={t("emoji.remove-pack", { title: packTitle(pack, t) })}
          data-testid="remove-pack"
          onClick={() => library.uninstallPack(pack).catch((failure: unknown) => setError(userFacingError(failure)))}
        />
      </div>
    );
  };

  return (
    <Sheet title={t("emoji.sticker-packs")} onClose={onClose} data-testid="sticker-packs">
      <div className="browser">
        <section className="browser-section">
          <SectionHeading>{t("emoji.add-by-link")}</SectionHeading>
          <TextField
            label={t("emoji.pack-link")}
            hideLabel
            placeholder={t("emoji.pack-link")}
            value={link}
            onChange={setLink}
            autoCapitalize="none"
            autoCorrect={false}
            enterKeyHint="go"
            onSubmit={() => void lookUp()}
            helper={t("emoji.pack-link-hint")}
            data-testid="pack-link"
          />
          <Button size="compact" emphasis="secondary" disabled={lookupInput(link) === null} loading={lookingUp} data-testid="pack-open-link" onClick={() => void lookUp()}>
            {t("emoji.open-link")}
          </Button>
        </section>
        {state.packs.length > 0 && (
          <section className="browser-section" data-testid="packs-installed">
            <SectionHeading>{t("emoji.installed")}</SectionHeading>
            {state.packs.map((pack) => row(pack, true))}
          </section>
        )}
        <section className="browser-section" data-testid="packs-discover">
          <SectionHeading>{t("emoji.discover")}</SectionHeading>
          <SearchField prompt={t("emoji.search-packs")} query={found.search} onChange={found.setSearch} data-testid="packs-search" />
          <Discover
            state={found.state(discovered.length)}
            none={t("emoji.packs-none")}
            noMatches={t("emoji.packs-no-match")}
            unreachable={t("emoji.packs-unreachable")}
            onRetry={found.retry}
            error={found.error}
            errorTitle={t("emoji.sticker-packs")}
            onErrorClose={found.clearError}
          >
            {discovered.map((pack) => row(pack, false))}
          </Discover>
          <p className="browser-note">{t("emoji.packs-public")}</p>
        </section>
      </div>
      {error !== null && (
        <ConfirmDialog title={t("emoji.sticker-packs")} message={error} cancelLabel={t("emoji.ok")} onClose={() => setError(null)} />
      )}
    </Sheet>
  );
}

function StickerPackDetail({ library, pack, onBack, onClose }: { library: Library; pack: StickerPack; onBack: () => void; onClose: () => void }) {
  const t = useT();
  const [, state] = useLibrary(library.scopeId);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const installed = state.packs.some(({ coordinate }) => coordinate === pack.coordinate);
  const title = packTitle(pack, t);
  const description = packDescription(pack);

  // Made here; a pack without a link that can be used offers no Share.
  useEffect(() => {
    let current = true;
    library.packLink(pack).then(
      (made) => current && setLink(made),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [library, pack]);

  const toggle = async () => {
    if (working) return;
    setWorking(true);
    try {
      if (installed) await library.uninstallPack(pack);
      else await library.installPack(pack);
    } catch (failure) {
      setError(userFacingError(failure));
    } finally {
      setWorking(false);
    }
  };
  const share = async () => {
    if (link === null) return;
    if (navigator.share) {
      await navigator.share({ title, url: link }).catch(() => undefined);
      return;
    }
    await navigator.clipboard?.writeText(link);
    toasts.success({ title: t("emoji.share-copied") });
  };

  return (
    <Sheet title={title} onBack={onBack} onClose={onClose} data-testid="sticker-pack">
      <div className="browser detail">
        <div className="detail-head">
          <div className="detail-facts">
            <p>{packSummary(pack, t)}</p>
            <p className="detail-author">{t("emoji.by", { author: personName(npubOf(pack.authorPubkeyHex)) ?? "" })}</p>
          </div>
          {link !== null && <IconButton icon="share" label={t("emoji.share")} data-testid="pack-share" onClick={() => void share()} />}
          {working ? (
            <Spinner />
          ) : (
            <Button
              size="compact"
              emphasis={installed ? "danger-text" : "primary"}
              data-testid={installed ? "pack-remove" : "pack-add"}
              onClick={() => void toggle()}
            >
              {installed ? t("emoji.remove") : t("emoji.add")}
            </Button>
          )}
        </div>
        {description && <p className="detail-description">{description}</p>}
        <StickerGrid library={library} stickers={pack.stickers} />
        <Egress />
      </div>
      {error !== null && <ConfirmDialog title={title} message={error} cancelLabel={t("emoji.ok")} onClose={() => setError(null)} />}
    </Sheet>
  );
}
