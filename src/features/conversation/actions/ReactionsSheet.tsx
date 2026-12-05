// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageDetailsSheets.swift (ReactionDetailsSheet) and
// MessageReactionsModel.swift (MessageReactionsModel)
// Everybody who reacted to a message. It is read again whenever the conversation changes.
import { useEffect, useRef, useState } from "react";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { useT, userFacingError } from "../../../i18n";
import { Button, EmptyState, ErrorState, ListRow, LoadingState, Sheet } from "../../../ui";
import { PersonAvatar } from "../../people/PersonAvatar";
import { personName } from "../../chats/text";
import { nicknameOf } from "../../profile/nicknames";
import { npubOf } from "../messages/bech32";
import { nameOf } from "../messages/rules";
import { elided, reactionEmoji } from "../messages/sanitize";
import { PersonName } from "./InfoSheet";
import { detailsContent, keptFilter, reactorsOf, type ReactionsRead } from "./reactions";
import { shortKey } from "./rules";
import type { Acting } from "./useActing";

/** A read is fast: only a slow one says that it loads. */
export const loadingDelay = 300;

export function ReactionsSheet({
  acting,
  messageIdHex,
  initialEmoji,
  onClose,
}: {
  acting: Acting;
  messageIdHex: string;
  initialEmoji: string | null;
  onClose: () => void;
}) {
  const t = useT();
  const { commands } = useBackend();
  const { scopeId, groupIdHex, composing } = acting.options;
  const { ownAccountIdHex: own, canSend } = acting.viewer;
  const { window } = acting.open.state;
  const [read, setRead] = useState<ReactionsRead>({ phase: "loading", reactions: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const [chosen, setChosen] = useState(initialEmoji);
  const token = useRef(0);

  const revision = window ? JSON.stringify(window.revision) : "";
  useBackendEvent("runtimeStateChanged", ({ state }) => {
    if (state.phase === "running") setAttempt((count) => count + 1);
  });
  useEffect(() => {
    token.current += 1;
    const current = token.current;
    setRead((before) => ({ ...before, phase: "loading" }));
    unwrap(commands.messageReactions(scopeId, groupIdHex, messageIdHex)).then(
      (reactions) => {
        if (token.current === current) setRead({ phase: "loaded", reactions, error: null });
      },
      (error: unknown) => {
        if (token.current === current) setRead((before) => ({ ...before, phase: "failed", error }));
      },
    );
    return () => {
      token.current += 1;
    };
  }, [commands, scopeId, groupIdHex, messageIdHex, revision, attempt]);

  const projected = window?.messages.find(({ timeline }) => timeline.messageIdHex === messageIdHex)?.references.reactions ?? null;
  const content = detailsContent(read, projected, own);
  const filter = keptFilter(chosen, content);

  const isLoading = content.type === "loading";
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!isLoading) return;
    const timer = setTimeout(() => setSlow(true), loadingDelay);
    return () => clearTimeout(timer);
  }, [isLoading]);

  // Those the window does not name can still be members.
  const name = (id: string) => {
    if (window?.identities.has(id)) return nameOf(id, window.identities, t);
    return nicknameOf(id) ?? personName(composing.candidates.find(({ accountIdHex }) => accountIdHex === id)?.displayName) ?? t("chats.unknown-user");
  };
  const retry = () => setAttempt((count) => count + 1);
  const remove = async () => {
    await acting.model.removeOwnReactions(messageIdHex);
    if (acting.model.reactionsOf(messageIdHex)?.items.length === 0) onClose();
  };

  return (
    <Sheet title={t("messageActions.reactions")} onClose={onClose} data-testid="reactions-sheet">
      {content.type === "loading" && <div className="action-reactions-wait">{slow && <LoadingState />}</div>}
      {content.type === "failed" && (
        <ErrorState title={t("messageActions.reactions-failed")} message={userFacingError(content.error)} onRetry={retry} />
      )}
      {content.type === "empty" && (
        <EmptyState icon="smile" title={t("messageActions.no-reactions")}>
          {t("messageActions.no-reactions-hint")}
        </EmptyState>
      )}
      {content.type === "details" && (
        <>
          <div className="action-filters" role="group" aria-label={t("messageActions.reactions")}>
            <Filter
              label={t("messageActions.all")}
              count={content.groups.reduce((sum, { count }) => sum + count, 0)}
              on={filter === null}
              onClick={() => setChosen(null)}
            />
            {content.groups.map(({ emoji, count }) => (
              <Filter
                key={emoji}
                label={elided(reactionEmoji(emoji), 8)}
                count={count}
                on={filter === emoji}
                onClick={() => setChosen(emoji)}
              />
            ))}
          </div>
          {content.refreshFailed && (
            <div className="action-refresh" role="status">
              <span>{t("messageActions.reactions-refresh-failed")}</span>
              <Button size="compact" emphasis="text" data-testid="reactions-retry" onClick={retry}>
                {t("ui.retry")}
              </Button>
            </div>
          )}
          <ul className="action-reactors">
            {reactorsOf(content.groups, filter, own, name).map(({ sender, emojis }) => (
              <li key={sender} data-testid="reactor">
                <ListRow
                  avatar={<PersonAvatar accountIdHex={sender} name={name(sender)} size={44} />}
                  label={<PersonName name={name(sender)} isOwn={sender === own} />}
                  subtitle={<span className="ui-mono">{shortKey(npubOf(sender.toLowerCase()))}</span>}
                  trailing={<span className="action-reacted">{emojis.map((emoji) => elided(reactionEmoji(emoji), 8)).join(" ")}</span>}
                />
                {sender === own && canSend && (
                  <div className="action-remove">
                    <Button size="compact" emphasis="danger-text" data-testid="remove-reactions" onClick={() => void remove()}>
                      {t("messageActions.remove-own-reactions")}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  );
}

function Filter({ label, count, on, onClick }: { label: string; count: number; on: boolean; onClick: () => void }) {
  return (
    <button type="button" className="action-filter" aria-pressed={on} data-testid="reaction-filter" onClick={onClick}>
      <span>
        {label} <small>{new Intl.NumberFormat().format(count)}</small>
      </span>
    </button>
  );
}
