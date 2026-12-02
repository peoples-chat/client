// SPDX-License-Identifier: AGPL-3.0-only
// The headers of what a section opens, after d-chats, d-details and m-chat.
import type { ReactNode } from "react";
import { useApp } from "../app/context";
import { useT } from "../i18n";
import { BackButton, IconButton } from "../ui";
import { useLayout } from "./layout";

/** A conversation or a page: back on a phone, then what it is, then its buttons. */
export function PaneHeader({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const { navigation } = useApp();
  const { columns } = useLayout();
  return (
    <header className="pane-header">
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
export function DetailsHeader({ title, onBack }: { title: string; onBack?: () => void }) {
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
      <h2>{title}</h2>
      {detailsBeside && <IconButton icon="close" label={t("ui.close")} data-testid="details-close" onClick={close} />}
    </header>
  );
}
