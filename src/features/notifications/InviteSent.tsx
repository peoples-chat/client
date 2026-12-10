// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invite links, and asks to notify the moment a new account's setup is done
// (whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift, enableNotificationsByDefault). "Invite sent" (#409,
// board 7.1.6): where a new account's first shared invite ends, with the reason for the question the system asks next.
import { useEffect, useId, useRef } from "react";
import { useT } from "../../i18n";
import { Button, Icon } from "../../ui";
import "./notifications.css";

export function InviteSent({
  asks,
  onDone,
}: {
  /** The system's question comes next: the screen says why. */
  asks: boolean;
  /** "Go to my chats". */
  onDone: () => void;
}) {
  const t = useT();
  const titleId = useId();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), []);
  return (
    <div className="invite-sent" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="invite-sent">
      <main className="invite-sent-body">
        <span className="invite-sent-icon">
          <Icon name="tick" size={36} />
        </span>
        <h1 id={titleId}>{t("notifications.invite-sent")}</h1>
        <p className="invite-sent-text" data-testid="invite-sent-text">
          {t("notifications.invite-sent-text")}
        </p>
        {asks && (
          <div className="invite-sent-reason" data-testid="invite-sent-reason">
            <Icon name="bell" size={22} />
            <p>{t("notifications.invite-sent-reason")}</p>
          </div>
        )}
      </main>
      <footer className="invite-sent-footer">
        <Button ref={button} data-testid="invite-sent-done" onClick={onDone}>
          {t("notifications.go-to-chats")}
        </Button>
      </footer>
    </div>
  );
}
