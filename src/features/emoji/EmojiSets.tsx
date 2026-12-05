// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/EmojiSetViews.swift (EmojiSetBrowserView,
// EmojiSetRow, EmojiSetDetailView, EmojiSetEgressDisclosure)
// Emoji sets: by link, installed, from the account's own list, and found on the relays; one set, installed or not.
// Browsing is text only. A set's pictures are fetched once it is opened, and every one of them when it is installed.
import { useEffect, useState } from "react";
import type { EmojiSet } from "../../backend/backend";
import { hasCode } from "../../backend/call";
import { useT, userFacingError } from "../../i18n";
import { Button, ConfirmDialog, Icon, ListRow, SearchField, SectionHeading, Sheet, Spinner, TextField } from "../../ui";
import { personName } from "../chats/text";
import { npubOf } from "../conversation/messages/bech32";
import { Discover, useDiscovery } from "./Discover";
import { type Library, useLibrary } from "./library";
import { SetImage } from "./Pictures";
import {
  fraction,
  hostsOf,
  lookupInput,
  setAction,
  setDescription,
  setSummary,
  setTitle,
  skippedCount,
} from "./rules";

export function EmojiSetsBrowser({ scopeId, onBack, onClose }: { scopeId: string; onBack?: () => void; onClose: () => void }) {
  const t = useT();
  const [library, state] = useLibrary(scopeId);
  const [opened, setOpened] = useState<EmojiSet | null>(null);
  const [link, setLink] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<EmojiSet[]>([]);
  const installed = new Set(state.sets.map(({ coordinate }) => coordinate));
  const found = useDiscovery(
    (force, search) => library.syncSets(force, search),
    (search) => library.discoverSets(search),
  );

  useEffect(() => {
    void library.loadSets();
    // Text only. A failure leaves the section out; Discover still works.
    void library.suggestedSets().then(setSuggestions, () => undefined);
  }, [library]);

  if (opened) return <EmojiSetDetail library={library} shown={opened} onBack={() => setOpened(null)} onClose={onClose} />;

  const lookUp = async () => {
    const input = lookupInput(link);
    if (input === null || lookingUp) return;
    setLookingUp(true);
    try {
      setOpened(await library.lookUpSet(input));
      setLink("");
    } catch (failure) {
      setError(userFacingError(failure));
    } finally {
      setLookingUp(false);
    }
  };

  const row = (set: EmojiSet) => {
    const progress = state.progress[set.coordinate];
    const share = progress && fraction(progress);
    return (
      <ListRow
        key={set.coordinate}
        icon="smile"
        label={setTitle(set, t)}
        subtitle={
          <>
            {setSummary(set, t)}
            {progress ? (
              <progress className="set-progress" aria-label={t("emoji.installing")} value={share ?? undefined} max={1} />
            ) : (
              set.installed?.updateAvailable && <span className="set-update"> · {t("emoji.update-available")}</span>
            )}
          </>
        }
        chevron
        data-testid="emoji-set-row"
        onClick={() => setOpened(set)}
      />
    );
  };
  const pending = suggestions.filter(({ coordinate }) => !installed.has(coordinate));
  const discovered = found.items.filter(({ coordinate }) => !installed.has(coordinate));

  return (
    <Sheet title={t("emoji.emoji-sets")} onBack={onBack} onClose={onClose} data-testid="emoji-sets">
      <div className="browser">
        <section className="browser-section">
          <SectionHeading>{t("emoji.add-by-link")}</SectionHeading>
          <TextField
            label={t("emoji.set-address")}
            hideLabel
            placeholder={t("emoji.set-address")}
            value={link}
            onChange={setLink}
            autoCapitalize="none"
            autoCorrect={false}
            enterKeyHint="go"
            onSubmit={() => void lookUp()}
            helper={t("emoji.set-link-hint")}
            data-testid="set-link"
          />
          <Button size="compact" emphasis="secondary" disabled={lookupInput(link) === null} loading={lookingUp} data-testid="set-open-link" onClick={() => void lookUp()}>
            {t("emoji.open-link")}
          </Button>
        </section>
        {state.sets.length > 0 && (
          <section className="browser-section" data-testid="sets-installed">
            <SectionHeading>{t("emoji.installed")}</SectionHeading>
            {state.sets.map(row)}
          </section>
        )}
        {pending.length > 0 && (
          <section className="browser-section" data-testid="sets-suggested">
            <SectionHeading>{t("emoji.from-list")}</SectionHeading>
            {pending.map(row)}
            <p className="browser-note">{t("emoji.from-list-hint")}</p>
          </section>
        )}
        <section className="browser-section" data-testid="sets-discover">
          <SectionHeading>{t("emoji.discover")}</SectionHeading>
          <SearchField prompt={t("emoji.search-sets")} query={found.search} onChange={found.setSearch} data-testid="sets-search" />
          <Discover
            state={found.state(discovered.length)}
            none={t("emoji.sets-none")}
            noMatches={t("emoji.sets-no-match")}
            unreachable={t("emoji.sets-unreachable")}
            onRetry={found.retry}
            error={found.error}
            errorTitle={t("emoji.emoji-sets")}
            onErrorClose={found.clearError}
          >
            {discovered.map(row)}
          </Discover>
          <p className="browser-note">{t("emoji.sets-egress")}</p>
        </section>
      </div>
      {error !== null && (
        <ConfirmDialog title={t("emoji.emoji-sets")} message={error} cancelLabel={t("emoji.ok")} onClose={() => setError(null)} />
      )}
    </Sheet>
  );
}

function EmojiSetDetail({
  library,
  shown,
  onBack,
  onClose,
}: {
  library: Library;
  shown: EmojiSet;
  onBack: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [, state] = useLibrary(library.scopeId);
  const [set, setSet] = useState(shown);
  const [working, setWorking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const installed = state.sets.some(({ coordinate }) => coordinate === set.coordinate);
  const progress = state.progress[set.coordinate];
  const action = setAction(set, installed);
  const title = setTitle(set, t);
  const description = setDescription(set);
  const skipped = skippedCount(set);
  const hosts = hostsOf(set);
  // What this device stored is read here, not from the host; not while a newer version is shown.
  const stored = new Map(
    installed && !set.installed?.updateAvailable
      ? state.installedEmoji.filter((one) => one.setCoordinate === set.coordinate).map((one) => [one.shortcode, one])
      : [],
  );

  const perform = async (what: "install" | "remove") => {
    if (working) return;
    setWorking(what === "remove");
    try {
      if (what === "remove") {
        await library.uninstallSet(set.coordinate);
        const current = await library.currentSet(set.coordinate).catch(() => null);
        if (current) setSet(current);
      } else {
        const result = await library.installSet(set);
        setSet(result.set);
        if (result.skipped.length > 0) setMessage(t("emoji.not-installed", { count: result.skipped.length }));
      }
    } catch (failure) {
      if (hasCode(failure, "EmojiSetInstallCancelled")) return;
      if (hasCode(failure, "EmojiSetChanged")) {
        const current = await library.currentSet(set.coordinate).catch(() => null);
        if (current) setSet(current);
      }
      setMessage(userFacingError(failure));
    } finally {
      setWorking(false);
    }
  };

  return (
    <Sheet title={title} onBack={onBack} onClose={onClose} data-testid="emoji-set">
      <div className="browser detail">
        <div className="detail-head">
          <div className="detail-facts">
            <p>{setSummary(set, t)}</p>
            <p className="detail-author">{t("emoji.by", { author: personName(npubOf(set.authorPubkeyHex)) ?? "" })}</p>
          </div>
          {working || progress ? (
            <Spinner />
          ) : action === "install" ? (
            <Button size="compact" data-testid="set-install" onClick={() => void perform("install")}>
              {t("emoji.install")}
            </Button>
          ) : action === "update" ? (
            <Button size="compact" data-testid="set-update" onClick={() => void perform("install")}>
              {t("emoji.update")}
            </Button>
          ) : (
            <Button size="compact" emphasis="danger-text" data-testid="set-remove" onClick={() => setConfirming(true)}>
              {t("emoji.remove")}
            </Button>
          )}
        </div>
        {description && <p className="detail-description">{description}</p>}
        {skipped > 0 && (
          <p className="detail-note" data-testid="set-skipped">
            <Icon name="info" size={16} />
            {t("emoji.skipped-note", { count: skipped })}
          </p>
        )}
        {progress && (
          <div className="set-installing" data-testid="set-progress">
            <progress aria-label={t("emoji.installing")} value={fraction(progress) ?? undefined} max={1} />
            <span>{t("emoji.installing-of", { completed: progress.completedEmoji, total: progress.totalEmoji })}</span>
            <Button size="compact" emphasis="text" data-testid="set-cancel" onClick={() => library.cancelInstall(set.coordinate)}>
              {t("emoji.cancel")}
            </Button>
          </div>
        )}
        <ul className="set-grid" aria-label={title}>
          {set.emoji.map(({ shortcode }) => {
            const one = stored.get(shortcode);
            return (
              <li key={shortcode} className="set-cell">
                <SetImage
                  library={library}
                  label={shortcode}
                  source={
                    one
                      ? { type: "installed", coordinate: one.setCoordinate, shortcode, sha256: one.sha256 }
                      : { type: "preview", coordinate: set.coordinate, eventIdHex: set.eventIdHex, shortcode }
                  }
                />
                <span className="set-shortcode" aria-hidden="true">
                  {shortcode}
                </span>
              </li>
            );
          })}
        </ul>
        {hosts.length > 0 && <p className="browser-note">{t("emoji.hosts", { hosts: hosts.join(", ") })}</p>}
        <p className="browser-note">{t("emoji.sets-egress")}</p>
        {installed && action === "update" && (
          <Button size="compact" emphasis="danger-text" disabled={working || progress !== undefined} data-testid="set-remove" onClick={() => setConfirming(true)}>
            {t("emoji.remove-set")}
          </Button>
        )}
      </div>
      {confirming && (
        <ConfirmDialog
          title={t("emoji.remove-set-title")}
          message={t("emoji.remove-set-message")}
          action={{ label: t("emoji.remove"), destructive: true }}
          onConfirm={() => void perform("remove")}
          onClose={() => setConfirming(false)}
        />
      )}
      {message !== null && <ConfirmDialog title={title} message={message} cancelLabel={t("emoji.ok")} onClose={() => setMessage(null)} />}
    </Sheet>
  );
}
