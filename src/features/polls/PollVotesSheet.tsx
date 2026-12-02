// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/PollVotesSheet.swift, ConversationViewModel.swift
// (showPollVotes, reprojectPollVotes), and whitenoise-ios/whitenoise-ios/Conversation/PollVotesSheet.swift (a poll that is gone)
// Who voted for what. Votes are not anonymous, and the sheet says so.
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PollProjection } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { useT } from "../../i18n";
import { Badge, Button, EmptyState, Icon, ListRow, LoadingState, Sheet, Spinner } from "../../ui";
import { PersonAvatar } from "../people/PersonAvatar";
import { personName } from "../chats/text";
import type { Composing } from "../conversation/composer/useComposer";
import { nameOf } from "../conversation/messages/rules";
import { useDisplayLocale } from "../conversation/messages/useMarkdown";
import "./polls.css";
import { dateText, pollText } from "./rules";
import { createPollVotes, type VoteGroup, voteGroups } from "./votes";

/** A read is fast: only a slow one says that it loads. */
const loadingDelay = 300;

export function PollVotesSheet({
  composing,
  scopeId,
  groupIdHex,
  ownAccountIdHex,
  messageIdHex,
  poll,
  blocked,
  onClose,
}: {
  composing: Pick<Composing, "open" | "candidates">;
  scopeId: string;
  groupIdHex: string;
  ownAccountIdHex: string;
  messageIdHex: string;
  /** MDK's, without a vote on its way. */
  poll: PollProjection;
  /** The people the account blocked, in lower case. */
  blocked: ReadonlySet<string>;
  onClose: () => void;
}) {
  const t = useT();
  const { commands } = useBackend();
  const { window } = composing.open.state;
  const first = useRef(poll);
  const votes = useMemo(
    () =>
      createPollVotes(
        (after, limit) =>
          unwrap(
            commands.pollVotes(scopeId, groupIdHex, messageIdHex, after?.votedAt ?? null, after?.voterAccountIdHex ?? null, limit),
          ),
        first.current,
      ),
    [commands, scopeId, groupIdHex, messageIdHex],
  );
  const state = useSyncExternalStore(votes.subscribe, votes.state);

  useEffect(() => {
    void votes.reload();
    return () => votes.cancel();
  }, [votes]);

  // Who voted for what can change without the tally, so every revision counts. A window without the poll says nothing of it.
  const revision = window ? JSON.stringify(window.revision) : "";
  const seen = useRef(revision);
  const row = window?.messages.find(({ timeline }) => timeline.messageIdHex === messageIdHex)?.timeline;
  useEffect(() => {
    if (seen.current === revision) return;
    seen.current = revision;
    if (row) void votes.reproject(row.deleted ? null : row.poll);
    else if (votes.state().poll) void votes.refresh();
  }, [votes, revision, row]);
  useBackendEvent("runtimeStateChanged", ({ state: runtime }) => {
    if (runtime.phase === "running" && votes.state().poll) void votes.refresh();
  });

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!state.loading) return;
    const timer = setTimeout(() => setSlow(true), loadingDelay);
    return () => clearTimeout(timer);
  }, [state.loading]);

  // Those the window does not name can still be members, or have been.
  const name = (id: string) => {
    if (window?.identities.has(id)) return nameOf(id, window.identities, t);
    return personName(composing.candidates.find(({ accountIdHex }) => accountIdHex === id)?.displayName) ?? t("chats.unknown-user");
  };

  const isEmpty = state.votes.length === 0;
  return (
    <Sheet title={t("polls.votes-title")} onClose={onClose} data-testid="poll-votes">
      {state.poll === null ? (
        <EmptyState icon="info" title={t("polls.gone")}>
          {t("polls.gone-hint")}
        </EmptyState>
      ) : (
        <>
          <div className="poll-votes-head">
            <p className="poll-votes-question">{pollText(state.poll.question)}</p>
            <p className="poll-votes-count" data-testid="poll-votes-count">
              {t("polls.votes", { count: state.poll.participants })}
            </p>
            <p className="poll-votes-note">
              <Icon name="eye" size={16} />
              {t("polls.votes-visible")}
            </p>
          </div>
          {isEmpty && state.hasLoaded && !state.loading && !state.failed && (
            <p className="poll-votes-none" data-testid="poll-no-votes">
              {t("polls.no-votes")}
            </p>
          )}
          {isEmpty && state.loading && <div className="poll-votes-wait">{slow && <LoadingState />}</div>}
          {!isEmpty && voteGroups(state, blocked).map((group) => (
            <Group key={group.option.id} group={group} name={name} own={ownAccountIdHex} />
          ))}
          {(state.failed || state.hasMoreAfter || (slow && !isEmpty)) && (
            <div className="poll-votes-foot">
              {state.failed && (
                <p role="alert" data-testid="poll-votes-failed">
                  {t("polls.votes-failed")}
                </p>
              )}
              {state.failed || state.hasMoreAfter ? (
                <Button
                  size="compact"
                  emphasis="secondary"
                  loading={slow}
                  data-testid={state.failed ? "poll-votes-retry" : "poll-votes-more"}
                  onClick={() => void (state.failed ? votes.retry() : votes.loadMore())}
                >
                  {t(state.failed ? "ui.retry" : "polls.load-more")}
                </Button>
              ) : (
                <Spinner />
              )}
            </div>
          )}
        </>
      )}
      <div className="poll-actions">
        <Button size="standard" emphasis="secondary" data-testid="poll-votes-done" onClick={onClose}>
          {t("polls.done")}
        </Button>
      </div>
    </Sheet>
  );
}

function Group({
  group: { option, voters },
  name,
  own,
}: {
  group: VoteGroup;
  name: (accountIdHex: string) => string;
  own: string;
}) {
  const t = useT();
  const locale = useDisplayLocale();
  const id = useId();
  return (
    <section className="poll-group" aria-labelledby={id} data-testid="poll-group">
      <h3 id={id}>
        <span>{pollText(option.label)}</span>
        <small>{t("polls.votes", { count: option.votes })}</small>
      </h3>
      <ul>
        {voters.map(({ accountIdHex, votedAt, blocked }) => (
          <li key={accountIdHex}>
            <ListRow
              avatar={<PersonAvatar accountIdHex={accountIdHex} name={name(accountIdHex)} size={40} />}
              label={accountIdHex.toLowerCase() === own.toLowerCase() ? t("polls.you") : name(accountIdHex)}
              subtitle={dateText(votedAt, locale)}
              trailing={blocked && <Badge text={t("polls.blocked")} emphasis="neutral" />}
              data-testid="poll-voter"
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
