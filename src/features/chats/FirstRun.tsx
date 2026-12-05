// SPDX-License-Identifier: AGPL-3.0-only
// The chat list of a new account, after m-chats-first. White Noise has no such screen.
import { useT } from "../../i18n";
import { Avatar, Button } from "../../ui";

/** What the first steps lead to. A step without its feature is not shown. */
export interface FirstSteps {
  invite?: () => void;
  linkDevice?: () => void;
}

export function FirstRun({ invite, linkDevice }: FirstSteps) {
  const t = useT();
  return (
    <>
      {invite && (
        <div className="chat-first-card" data-testid="first-invite">
          <div>
            <p className="chat-first-title">{t("chats.first-invite")}</p>
            <p>{t("chats.first-invite-hint")}</p>
          </div>
          <Button size="compact" icon="user-plus" data-testid="first-invite-action" onClick={invite}>
            {t("chats.first-invite-action")}
          </Button>
        </div>
      )}
      {linkDevice && (
        <div className="chat-first-rows">
          <button type="button" className="chat-open" data-testid="first-link" onClick={linkDevice}>
            <Avatar name="" icon="computer" size={48} />
            <span className="chat-row-text">
              <span className="chat-row-title">{t("chats.first-link")}</span>
              <span className="chat-row-preview">
                <span>{t("chats.first-link-hint")}</span>
              </span>
            </span>
          </button>
        </div>
      )}
    </>
  );
}
