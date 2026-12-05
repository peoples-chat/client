// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/BlockUserSection.swift (BlockUserActions,
// BlockPublishingRow) and whitenoise-mac/whitenoise-mac/Views/MessageModerationActions.swift (blockUserConfirmation) and
// ContactBlockingSection.swift
// Blocking one person: the question before it, and the control of a screen about that person.
import { useId, useState } from "react";
import { useT } from "../../i18n";
import { Button, Dialog, ListRow, Spinner } from "../../ui";
import { type BlockList, useBlockList, useTeamReporting } from "./blockList";
import { blockAction, normalizedAccountId } from "./rules";
import "./safety.css";

/**
 * "Block this user?" with Block User and, when there is a team to report to, Block and Report; or "Unblock this user?". It
 * closes as soon as it is answered.
 */
export function BlockDialog({
  blocking,
  team,
  onBlock,
  onUnblock,
  onClose,
}: {
  blocking: boolean;
  /** Offers Block and Report. */
  team: boolean;
  onBlock?: (reporting: boolean) => void;
  onUnblock?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const messageId = useId();
  const answer = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <Dialog title={t(blocking ? "safety.block-title" : "safety.unblock-title")} onClose={onClose} data-testid="block-dialog">
      <div className="safety-dialog" aria-describedby={messageId}>
        <p id={messageId} className="ui-alert-message">
          {t(blocking ? (team ? "safety.block-message-team" : "safety.block-message") : "safety.unblock-message")}
        </p>
        <div className="ui-alert-actions">
          {blocking && team && (
            <Button size="standard" emphasis="danger" data-testid="block-and-report" onClick={answer(() => onBlock?.(true))}>
              {t("safety.block-and-report")}
            </Button>
          )}
          {blocking ? (
            <Button size="standard" emphasis="danger" data-testid="block-confirm" onClick={answer(() => onBlock?.(false))}>
              {t("safety.block-user")}
            </Button>
          ) : (
            <Button size="standard" data-testid="unblock-confirm" data-autofocus onClick={answer(() => onUnblock?.())}>
              {t("safety.unblock-user")}
            </Button>
          )}
          <Button size="standard" emphasis="secondary" data-autofocus={blocking} data-testid="cancel" onClick={onClose}>
            {t("ui.cancel")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** What went wrong with the list or a change, with Retry: the same change again, or the list read again. */
export function BlockError({ list, error, busy }: { list: BlockList; error: string; busy: boolean }) {
  const t = useT();
  return (
    <div className="safety-error" role="alert" data-testid="block-error">
      <p>{error}</p>
      <Button size="compact" emphasis="secondary" disabled={busy} data-testid="block-retry" onClick={() => void list.retry()}>
        {t("safety.retry")}
      </Button>
    </div>
  );
}

/**
 * Block or Unblock for a screen about one person, such as their profile. Always there: before the list came it does
 * nothing, and while a change publishes it says which way.
 */
export function BlockUserSection({ scopeId, accountIdHex }: { scopeId: string; accountIdHex: string }) {
  const t = useT();
  const { list, state } = useBlockList(scopeId);
  const team = useTeamReporting();
  const [asking, setAsking] = useState<boolean | null>(null);
  const target = normalizedAccountId(accountIdHex);
  const blocked = target !== null && list.isBlocked(target);
  const action = blockAction({
    loaded: state.loaded && target !== null && list.canMutate(target),
    publishing: state.saving && target !== null && state.saving.accountIdHex === target ? state.saving.blocked : null,
    uncertain: state.uncertain !== null,
    blocked,
    target,
  });
  return (
    <>
      {state.error !== null && <BlockError list={list} error={state.error} busy={state.saving !== null} />}
      {action.type === "publishing" ? (
        <ListRow
          icon="block"
          label={t(action.blocking ? "safety.blocking" : "safety.unblocking")}
          trailing={<Spinner />}
          data-testid="block-publishing"
        />
      ) : (
        <ListRow
          icon="block"
          danger={!action.blocked}
          label={t(action.blocked ? "safety.unblock" : "safety.block")}
          disabled={action.type === "inert"}
          data-testid="block-toggle"
          onClick={() => setAsking(!action.blocked)}
        />
      )}
      <p className="safety-footer">{t("safety.block-explained")}</p>
      {asking !== null && target !== null && (
        <BlockDialog
          blocking={asking}
          team={team}
          // The row says what went wrong with a block alone; Block and Report says it with the report.
          onBlock={(reporting) => void (reporting ? list.block(target, true) : list.setBlocked(true, target))}
          onUnblock={() => void list.setBlocked(false, target)}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );
}
