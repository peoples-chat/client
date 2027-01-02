// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/PollVotesSheet.swift, ConversationViewModel.swift
// (showPollVotes, reprojectPollVotes), and whitenoise-ios/whitenoise-ios/Conversation/PollVotesSheet.swift (a poll that is gone)
// Who voted for what, as the core keeps it (conversation/polls/votes.rs). Votes are not anonymous, and the sheet says so.
import { useEffect, useId, useRef, useState } from "react";
import type { PollProjection, PollVotes, VoteGroup } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { useT } from "../../i18n";
import { Badge, Button, EmptyState, Icon, ListRow, LoadingState, Sheet, Spinner } from "../../ui";
import { PersonAvatar } from "../people/PersonAvatar";
import { personName } from "../chats/text";
import type { Composing } from "../conversation/composer/useComposer";
import { nameOf } from "../conversation/messages/rules";
import { useDisplayLocale } from "../conversation/messages/useMarkdown";
import "./polls.css";
import { dateText, pollText } from "./rules";

/** A read is fast: only a slow one says that it loads. */
const loadingDelay = 300;

export function PollVotesSheet({
  composing,
  scopeId,
  groupIdHex,
  ownAccountIdHex,
  messageIdHex,
  poll: chosen,
  onClose,
}: {
  composing: Pick<Composing, "open" | "candidates">;
  scopeId: string;
  groupIdHex: string;
  ownAccountIdHex: string;
  messageIdHex: string;
  /** The poll as it was chosen: shown until the core has read it. */
  poll: PollProjection;
  onClose: () => void;
}) {
  const t = useT();
  const backend = useBackend();
  const { window } = composing.open.state;
  const [state, setState] = useState<PollVotes | null>(null);
  const subId = useRef<string | null>(null);

  useEffect(
    () =>
      followSubscription<PollVotes>(
        backend,
        (channel) => backend.commands.openPollVotes(scopeId, groupIdHex, messageIdHex, channel),
        {
          onSnapshot: (snapshot, id) => {
            subId.current = id;
            setState(snapshot);
          },
          onUpdate: setState,
        },
      ),
    [backend, scopeId, groupIdHex, messageIdHex],
  );
  // The next page, or what failed again. A sheet that closed meanwhile needs nothing.
  const more = () => {
    if (subId.current !== null) void backend.commands.morePollVotes(subId.current).catch(() => {});
  };

  const loading = state?.loading ?? true;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!loading) return;
    const timer = setTimeout(() => setSlow(true), loadingDelay);
    return () => clearTimeout(timer);
  }, [loading]);

  // Those the window does not name can still be members, or have been.
  const name = (id: string) => {
    if (window?.identities.has(id)) return nameOf(id, window.identities, t);
    return personName(composing.candidates.find(({ accountIdHex }) => accountIdHex === id)?.displayName) ?? t("chats.unknown-user");
  };

  const poll = state?.poll ?? chosen;
  const failed = state?.failed ?? false;
  const hasMoreAfter = state?.hasMoreAfter ?? false;
  const isEmpty = (state?.voters ?? 0) === 0;
  return (
    <Sheet title={t("polls.votes-title")} onClose={onClose} data-testid="poll-votes">
      {state?.gone ? (
        <EmptyState icon="info" title={t("polls.gone")}>
          {t("polls.gone-hint")}
        </EmptyState>
      ) : (
        <>
          <div className="poll-votes-head">
            <p className="poll-votes-question">{pollText(poll.question)}</p>
            <p className="poll-votes-count" data-testid="poll-votes-count">
              {t("polls.votes", { count: poll.participants })}
            </p>
            <p className="poll-votes-note">
              <Icon name="eye" size={16} />
              {t("polls.votes-visible")}
            </p>
          </div>
          {isEmpty && state?.hasLoaded && !loading && !failed && (
            <p className="poll-votes-none" data-testid="poll-no-votes">
              {t("polls.no-votes")}
            </p>
          )}
          {isEmpty && loading && <div className="poll-votes-wait">{slow && <LoadingState />}</div>}
          {!isEmpty &&
            state?.groups.map((group) => <Group key={group.option.id} group={group} name={name} own={ownAccountIdHex} />)}
          {(failed || hasMoreAfter || (slow && !isEmpty)) && (
            <div className="poll-votes-foot">
              {failed && (
                <p role="alert" data-testid="poll-votes-failed">
                  {t("polls.votes-failed")}
                </p>
              )}
              {failed || hasMoreAfter ? (
                <Button
                  size="compact"
                  emphasis="secondary"
                  loading={slow}
                  data-testid={failed ? "poll-votes-retry" : "poll-votes-more"}
                  onClick={more}
                >
                  {t(failed ? "ui.retry" : "polls.load-more")}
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
