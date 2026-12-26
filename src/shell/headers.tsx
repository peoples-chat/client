// SPDX-License-Identifier: AGPL-3.0-only
// The headers of what a section opens, after d-chats, d-details and m-chat.
import type { ReactNode } from "react";
import { useApp } from "../app/context";
import { useT } from "../i18n";
import { BackButton, IconButton } from "../ui";
import { useLayout } from "./layout";

/** What an open chat is: its header has the ink of a chat of two or of a group, or the radio's night. */
export type ChatTone = "direct" | "group" | "radio";

/**
 * A conversation or a page: back on a phone, then what it is, then its buttons. `divided` draws the design's hairline
 * under it on a phone too, where what is below scrolls under it (m-account, m-notifications; not m-profile).
 */
export function PaneHeader({
  children,
  actions,
  divided = false,
  tone,
}: {
  children: ReactNode;
  actions?: ReactNode;
  divided?: boolean;
  tone?: ChatTone;
}) {
  const { navigation } = useApp();
  const { columns } = useLayout();
  return (
    <header className="pane-header" data-divided={divided || undefined} data-tone={tone}>
      {columns === 1 && <BackButton data-testid="back" onClick={navigation.back} />}
      <div className="pane-header-main">{children}</div>
      {actions}
    </header>
  );
}

/**
 * Close beside the pane, back in its place. A page opened inside the details, such as the shared media of a group's, has
 * `onBack`: back leads to the details, and Close beside the pane still closes them.
 */
export function DetailsHeader({
  title,
  onBack,
  actions,
  titleOnlyBeside = false,
}: {
  title: string;
  onBack?: () => void;
  /** Buttons before Close, such as the "…" of a chat's details (m-contact). */
  actions?: ReactNode;
  /** In the pane's place the title is only read out: m-contact draws the page without one; d-details has it. */
  titleOnlyBeside?: boolean;
}) {
  const t = useT();
  const { navigation } = useApp();
  const { detailsBeside } = useLayout();
  const close = () => navigation.setDetails(false);
  return (
    <header className="details-header">
      {onBack ? (
        <BackButton data-testid="details-page-back" onClick={onBack} />
      ) : (
        !detailsBeside && <BackButton data-testid="details-back" onClick={close} />
      )}
      <h2 className={titleOnlyBeside && !detailsBeside ? "details-header-unseen" : undefined}>{title}</h2>
      {actions}
      {detailsBeside && <IconButton icon="close" label={t("ui.close")} data-testid="details-close" onClick={close} />}
    </header>
  );
}
