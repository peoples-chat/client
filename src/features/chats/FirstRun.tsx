// SPDX-License-Identifier: AGPL-3.0-only
// The chat list of a new profile, after boards 7.1.7, 7.2.4 and 7.1.12 (#396; m-chats-first). White Noise has no such
// screen: its empty list says that there are no chats.
import type { Invite } from "../../backend/backend";
import { useT } from "../../i18n";
import { Avatar, Button, EmptyState, type IconName } from "../../ui";
import type { PeopleCard } from "./dayOne";

/** What the first steps lead to. A step without its feature is not shown. */
export interface FirstSteps {
  /** Hands on a new invite link: the share sheet on a phone, "Invite people" on a computer (#393). */
  invite?: () => void;
  /** Hands on the link of an invite that is out once more. */
  shareAgain?: (invite: Invite) => void;
  /** New chat, to find somebody who is on peoples.chat already. */
  addSomeone?: () => void;
  /** A phone's linked devices, to use peoples.chat on a computer too. */
  linkDevice?: () => void;
}

/** The one card about people, until the profile has three chats besides its note to self. */
export function PeopleCardView({ card, steps }: { card: PeopleCard; steps: FirstSteps }) {
  const t = useT();
  const { invite, shareAgain } = steps;
  const action =
    card.type === "out"
      ? shareAgain && { label: t("chats.people-out-action"), icon: "share" as const, run: () => shareAgain(card.invite) }
      : invite && { label: t("chats.first-invite-action"), icon: "user-plus" as const, run: invite };
  if (!action) return null;
  const [title, hint] =
    card.type === "bring"
      ? [t("chats.first-invite"), t("chats.first-invite-hint")]
      : card.type === "more"
        ? [t("chats.people-more"), t("chats.people-more-hint")]
        : [t("chats.people-out"), t("chats.people-out-hint", { count: card.daysLeft })];
  return (
    <div className="chat-first-card" data-testid="first-invite" data-card={card.type}>
      <div>
        <p className="chat-first-title" data-testid="first-invite-title">
          {title}
        </p>
        <p data-testid="first-invite-hint">{hint}</p>
      </div>
      <Button size="compact" icon={action.icon} data-testid="first-invite-action" onClick={action.run}>
        {action.label}
      </Button>
    </div>
  );
}

/** "Get set up", while the note to self is the only chat. */
export function GetSetUp({ addSomeone, linkDevice }: FirstSteps) {
  const t = useT();
  if (!addSomeone && !linkDevice) return null;
  return (
    <section className="chat-first-rows" aria-labelledby="chat-get-set-up" data-testid="get-set-up">
      <h3 className="chat-first-heading" id="chat-get-set-up">
        {t("chats.get-set-up")}
      </h3>
      {addSomeone && <FirstRow testId="first-add" icon="user-plus" title={t("chats.first-add")} onClick={addSomeone} />}
      {linkDevice && <FirstRow testId="first-link" icon="computer" title={t("chats.first-link")} onClick={linkDevice} />}
    </section>
  );
}

function FirstRow({ testId, icon, title, onClick }: { testId: string; icon: IconName; title: string; onClick: () => void }) {
  return (
    <button type="button" className="chat-open chat-first-row" data-testid={testId} onClick={onClick}>
      <Avatar name="" icon={icon} size={48} />
      <span className="chat-row-text">
        <span className="chat-row-title">{title}</span>
      </span>
    </button>
  );
}

/** What a computer's pane offers while the note to self is the only chat and none is open. */
export interface PaneSteps {
  copyLink?: () => void;
  showCode?: () => void;
  linkPhone?: () => void;
}

/** "Bring your people" in a computer's pane (7.1.12). */
export function BringPeoplePane({ copyLink, showCode, linkPhone }: PaneSteps) {
  const t = useT();
  const buttons = [
    copyLink && { id: "pane-copy-link", icon: "copy" as const, label: t("people.copy-link"), run: copyLink },
    showCode && { id: "pane-show-code", icon: "qr-code" as const, label: t("chats.pane-show-code"), run: showCode },
    linkPhone && { id: "pane-link-phone", icon: "smartphone" as const, label: t("chats.pane-link-phone"), run: linkPhone },
  ].flatMap((button) => button || []);
  return (
    <div className="chat-bring-pane" data-testid="bring-people-pane">
      <EmptyState
        icon="users"
        title={t("chats.first-invite")}
        action={
          buttons.length > 0 && (
            <div className="chat-bring-actions">
              {buttons.map(({ id, icon, label, run }, index) => (
                <Button key={id} emphasis={index === 0 ? "primary" : "secondary"} icon={icon} data-testid={id} onClick={run}>
                  {label}
                </Button>
              ))}
            </div>
          )
        }
      >
        {t("chats.first-invite-hint")}
      </EmptyState>
    </div>
  );
}
