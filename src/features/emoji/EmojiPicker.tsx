// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/EmojiPicker.swift (EmojiPickerContent,
// EmojiPickerSheet, ComposerEmojiPanel, QuickReactionEditorView, EmojiSectionHeader)
// The emoji to pick from: search, recently used and the groups, with a rail to jump between them.
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { deviceStorage } from "../../app/deviceStorage";
import { useT } from "../../i18n";
import { Button, EmptyState, IconButton, LoadingState, SearchField, Sheet } from "../../ui";
import { defaultReactions, normalized, quickKey, quickReactions } from "../conversation/actions/quickReactions";
import { type Catalog, type CatalogEntry, categories, loadCatalog, searchCatalog } from "./catalog";
import { EmojiSetsBrowser } from "./EmojiSets";
import { recentEmoji, recordRecentEmoji, replacingQuick } from "./rules";

type CatalogState = { status: "loading" } | { status: "ready"; entries: Catalog } | { status: "failed" };

function useCatalog(): CatalogState {
  const [state, setState] = useState<CatalogState>({ status: "loading" });
  useEffect(() => {
    let current = true;
    loadCatalog().then(
      (entries) => current && setState({ status: "ready", entries }),
      () => current && setState({ status: "failed" }),
    );
    return () => {
      current = false;
    };
  }, []);
  return state;
}

export interface EmojiPickerProps {
  /** Only where there is room for it: the composer's tray has none. */
  showsSearch: boolean;
  onPick: (emoji: string) => void;
  /** Deletes what is before the caret, for the composer. */
  onDeleteBackward?: () => void;
  /** Search focused when it opens. */
  focusesSearch?: boolean;
}

export function EmojiPicker({ showsSearch, onPick, onDeleteBackward, focusesSearch }: EmojiPickerProps) {
  const t = useT();
  const catalog = useCatalog();
  const [query, setQuery] = useState("");
  const [recents, setRecents] = useState(recentEmoji);
  const [category, setCategory] = useState<number | null>(null);
  const [focused, setFocused] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);

  const sections = useMemo(() => {
    if (catalog.status !== "ready") return [];
    const { entries } = catalog;
    if (query.trim() !== "") return [{ id: "results", title: t("emoji.search-results"), entries: searchCatalog(entries, query) }];
    const byEmoji = new Map(entries.map((entry) => [entry.emoji, entry]));
    const recent = recents.flatMap((emoji) => byEmoji.get(emoji) ?? []);
    return [
      ...(recent.length > 0 ? [{ id: "recent", title: t("emoji.recent"), entries: recent }] : []),
      ...categories.map(({ id }) => ({
        id: `category-${id}`,
        title: t(`emoji.category-${id}` as "emoji.category-0"),
        entries: entries.filter((entry) => entry.group === id),
      })),
    ];
  }, [catalog, query, recents, t]);
  const flat = useMemo(() => sections.flatMap(({ entries }) => entries), [sections]);
  useEffect(() => setFocused(0), [query]);

  const pick = (entry: CatalogEntry) => {
    recordRecentEmoji(entry.emoji);
    setRecents(recentEmoji());
    onPick(entry.emoji);
  };

  const jump = (id: string, index: number | null) => {
    setCategory(index);
    scroller.current?.querySelector(`[data-section="${id}"]`)?.scrollIntoView({ block: "start" });
  };

  // One stop for the keyboard: the arrows move within the emoji.
  const onKeyDown = (event: KeyboardEvent) => {
    const columns = 8;
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    let next = focused;
    if (event.key in moves) next = focused + (moves[event.key] ?? 0);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = flat.length - 1;
    else return;
    event.preventDefault();
    next = Math.max(0, Math.min(flat.length - 1, next));
    setFocused(next);
    scroller.current?.querySelector<HTMLButtonElement>(`[data-index="${next}"]`)?.focus();
  };

  let index = 0;
  return (
    <div className="emoji-picker" data-testid="emoji-picker">
      {showsSearch && (
        <div className="emoji-search">
          <SearchField
            prompt={t("emoji.search")}
            query={query}
            onChange={setQuery}
            focusesOnAppear={focusesSearch}
            data-testid="emoji-search"
          />
        </div>
      )}
      {catalog.status === "loading" && <LoadingState />}
      {catalog.status === "failed" && (
        <div data-testid="emoji-unavailable">
          <EmptyState icon="smile" title={t("emoji.unavailable")}>
            {t("emoji.unavailable-hint")}
          </EmptyState>
        </div>
      )}
      {catalog.status === "ready" && (
        <div className="emoji-scroll" ref={scroller} onKeyDown={onKeyDown}>
          {flat.length === 0 && (
            <p className="emoji-none" role="status" data-testid="emoji-no-results">
              {t("emoji.no-results")}
            </p>
          )}
          {sections.map((section) =>
            section.entries.length === 0 ? null : (
              <section key={section.id} className="emoji-section" data-section={section.id} aria-label={section.title}>
                <h3 className="emoji-section-title">{section.title}</h3>
                <div className="emoji-grid">
                  {section.entries.map((entry) => {
                    const at = index++;
                    return (
                      <button
                        key={entry.emoji}
                        type="button"
                        className="emoji-cell"
                        aria-label={entry.name}
                        title={entry.name}
                        tabIndex={at === Math.min(focused, flat.length - 1) ? 0 : -1}
                        data-index={at}
                        data-testid="emoji-cell"
                        data-emoji={entry.emoji}
                        onFocus={() => setFocused(at)}
                        onClick={() => pick(entry)}
                      >
                        {entry.emoji}
                      </button>
                    );
                  })}
                </div>
              </section>
            ),
          )}
        </div>
      )}
      {catalog.status === "ready" && query.trim() === "" && (
        <div className="emoji-rail">
          <div className="emoji-rail-items" role="toolbar" aria-label={t("emoji.categories")}>
            <button
              type="button"
              className="emoji-rail-item"
              aria-label={t("emoji.recent")}
              data-testid="emoji-rail-recent"
              onClick={() => jump("recent", null)}
            >
              🕘
            </button>
            {categories.map(({ id, glyph }) => (
              <button
                key={id}
                type="button"
                className="emoji-rail-item"
                aria-label={t(`emoji.category-${id}` as "emoji.category-0")}
                aria-pressed={category === id}
                data-testid={`emoji-rail-${id}`}
                onClick={() => jump(`category-${id}`, id)}
              >
                {glyph}
              </button>
            ))}
          </div>
          {onDeleteBackward && (
            <IconButton icon="backspace" label={t("emoji.delete")} data-testid="emoji-delete" onClick={onDeleteBackward} />
          )}
        </div>
      )}
    </div>
  );
}

type Page = { type: "pick" } | { type: "sets" } | { type: "reactions" } | { type: "replace"; index: number };

/** The picker for a reaction, with the emoji sets and the user's six quick reactions behind it. */
export function EmojiPickerSheet({
  scopeId,
  onPick,
  onClose,
}: {
  /** The account's emoji sets can be browsed; null where there are none. */
  scopeId: string | null;
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [page, setPage] = useState<Page>({ type: "pick" });
  const [draft, setDraft] = useState(quickReactions);

  if (page.type === "sets" && scopeId !== null) {
    return <EmojiSetsBrowser scopeId={scopeId} onBack={() => setPage({ type: "pick" })} onClose={onClose} />;
  }
  if (page.type === "reactions") {
    return (
      <Sheet title={t("emoji.customize-reactions")} onBack={() => setPage({ type: "pick" })} onClose={onClose} data-testid="quick-reactions">
        <div className="quick-editor">
          <div className="quick-slots">
            {draft.map((emoji, index) => (
              <button
                key={`${index}-${emoji}`}
                type="button"
                className="quick-slot"
                aria-label={t("emoji.change-reaction", { index: index + 1 })}
                data-testid="quick-slot"
                onClick={() => setPage({ type: "replace", index })}
              >
                {emoji}
              </button>
            ))}
          </div>
          <p className="quick-hint">{t("emoji.customize-hint")}</p>
          <div className="quick-actions">
            <Button
              size="compact"
              emphasis="secondary"
              disabled={draft.join() === defaultReactions.join()}
              data-testid="quick-reset"
              onClick={() => setDraft([...defaultReactions])}
            >
              {t("emoji.reset")}
            </Button>
            <Button
              size="compact"
              data-testid="quick-done"
              onClick={() => {
                deviceStorage().setItem(quickKey, JSON.stringify(normalized(draft)));
                setPage({ type: "pick" });
              }}
            >
              {t("emoji.done")}
            </Button>
          </div>
        </div>
      </Sheet>
    );
  }
  if (page.type === "replace") {
    return (
      <Sheet title={t("emoji.choose-reaction")} onBack={() => setPage({ type: "reactions" })} onClose={onClose} data-testid="quick-choose">
        <EmojiPicker
          showsSearch
          focusesSearch
          onPick={(emoji) => {
            setDraft((before) => replacingQuick(before, page.index, emoji));
            setPage({ type: "reactions" });
          }}
        />
      </Sheet>
    );
  }
  return (
    <Sheet title={t("emoji.choose-reaction")} onClose={onClose} data-testid="emoji-sheet">
      <div className="emoji-sheet-tools">
        {scopeId !== null && (
          <IconButton icon="smile" label={t("emoji.emoji-sets")} popup="dialog" data-testid="open-emoji-sets" onClick={() => setPage({ type: "sets" })} />
        )}
        <IconButton
          icon="sliders"
          label={t("emoji.customize-reactions")}
          popup="dialog"
          data-testid="customize-reactions"
          onClick={() => {
            setDraft(quickReactions());
            setPage({ type: "reactions" });
          }}
        />
      </div>
      <EmojiPicker
        showsSearch
        focusesSearch
        onPick={(emoji) => {
          onPick(emoji);
          onClose();
        }}
      />
    </Sheet>
  );
}
