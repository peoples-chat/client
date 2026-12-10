// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Devices/PostLinkChatsNoticeView.swift
// (PostLinkChatsNoticeBannerContent) with DeviceLinkPresentation.swift's post-link wording. Boards 7.3.4 and 7.3.8
// Every link ends in a summary on the new device (#424, UI spec U35): "Bringing your chats over" with MDK's count while
// chats still come, then "What came over". White Noise shows it as a dismissible notice over the chats; here it is the end of
// the link, with the way to Sync status.
import { useApp } from "../../app/context";
import { useT } from "../../i18n";
import { Button, Icon, Sheet, Spinner } from "../../ui";
import { openSettingsPage, syncStatusPageId } from "../settings/account/pageIds";
import { linkSummary, newDeviceProgress } from "./syncStatus";
import { useDeviceLinks } from "./useDeviceLinks";
import "./devices.css";

/** The summary itself: in Link to another device's last step, and in the sheet after a link by code. */
export function LinkChatsSummary() {
  const t = useT();
  const { state } = useDeviceLinks();
  const summary = linkSummary(newDeviceProgress(state));

  if (summary.type === "bringing") {
    const share = summary.total > 0 ? summary.done / summary.total : 0;
    return (
      <div className="link-summary" data-testid="link-summary" data-summary="bringing">
        <span className="device-status-icon">
          <Spinner />
        </span>
        <h3 className="device-status-title">{t("devices.bringing-title")}</h3>
        <p className="link-summary-count" role="status" data-testid="link-summary-count">
          {t("devices.bringing-count", { done: summary.done, total: summary.total })}
        </p>
        <div
          className="link-summary-bar"
          role="progressbar"
          aria-label={t("devices.bringing-title")}
          aria-valuemin={0}
          aria-valuemax={summary.total}
          aria-valuenow={summary.done}
        >
          <span style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
        <p className="device-status-message">{t("devices.linked-message")}</p>
        {summary.closed > 0 && (
          <p className="link-summary-note" data-testid="link-summary-closed">
            {t("devices.not-ready-chats", { count: summary.closed })}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="link-summary" data-testid="link-summary" data-summary={summary.type}>
      <span className="device-status-icon device-status-success">
        <Icon name="tick" size={40} />
      </span>
      <h3 className="device-status-title">{t("devices.came-over-title")}</h3>
      {summary.type === "unknown" ? (
        <p className="device-status-message">{t("devices.came-over-unknown")}</p>
      ) : (
        <>
          <ul className="link-summary-lines" role="status">
            <li data-testid="link-summary-came">
              <Icon name="tick" size={18} />
              <span>{t("devices.came-over-chats", { count: summary.came })}</span>
            </li>
            {summary.closed > 0 && (
              <li data-testid="link-summary-closed">
                <Icon name="clock" size={18} />
                <span>{t("devices.not-ready-chats", { count: summary.closed })}</span>
              </li>
            )}
          </ul>
          {summary.closed > 0 && <p className="device-status-message">{t("devices.not-ready-message")}</p>}
        </>
      )}
    </div>
  );
}

/** "Sync status", which closes what it is in first. */
export function OpenSyncStatus({ onOpen }: { onOpen: () => void }) {
  const t = useT();
  const { navigation } = useApp();
  return (
    <Button
      emphasis="secondary"
      data-testid="open-sync-status"
      onClick={() => {
        onOpen();
        openSettingsPage(navigation, syncStatusPageId);
      }}
    >
      {t("devices.sync-status")}
    </Button>
  );
}

/** After a link by code opened the chats. */
export function LinkSummarySheet() {
  const t = useT();
  const { links } = useDeviceLinks();
  const close = () => links.sheetDismissed();
  return (
    <Sheet title={t("devices.device-linked")} onClose={close} data-testid="link-summary-sheet">
      <div className="device-flow">
        <LinkChatsSummary />
        <div className="device-actions">
          <Button data-testid="link-summary-done" onClick={close}>
            {t("devices.open-chats")}
          </Button>
          <OpenSyncStatus onOpen={close} />
        </div>
      </div>
    </Sheet>
  );
}
