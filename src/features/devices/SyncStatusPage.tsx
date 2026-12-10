// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/Settings/DevicesSettingsView.swift (ClosedChatsSection,
// the footer of LinkedDevicesSection), whitenoise-ios/whitenoise-ios/Devices/ClosedLinkedDeviceChatsView.swift ("All Chats
// Ready"), and the notices of whitenoise-mac/whitenoise-mac/Features/Safety/HistoryNoticesViewModel.swift. Board 7.9.15
// Settings → Linked devices → Sync status (#424, UI spec U35): one page for what the account's devices have and what still
// waits. It takes the place of the chat counts under Advanced and of the notices' list; the chat list's notice card opens
// it. Only what the back end reports: MDK counts the devices in a chat, but says not which, nor why one is missing.
import type { ChatHistoryImportState, HistoryNotice, LinkedDeviceChat } from "../../backend/backend";
import { useT } from "../../i18n";
import { Button, Icon, ListRow, LoadingState, SectionHeading } from "../../ui";
import { titleOf } from "../chats/preview";
import { useChatRow } from "../chats/useChats";
import { HistoryNoticeBanner, useHistoryNotices } from "../safety/HistoryNotices";
import { historyMessage } from "../safety/rules";
import { RunError, useRun } from "./LinkParts";
import { chatProgress, deviceIcon, deviceName } from "./presentation";
import { closedBucket, closedBuckets, closedLabel } from "./syncStatus";
import { type DeviceLinksState, hasDeviceGroup } from "./store";
import { useWantDeviceLinks } from "./useDeviceLinks";
import "./devices.css";

export function SyncStatusPage() {
  const { state } = useWantDeviceLinks();
  const scopeId = state.scope?.scopeId ?? null;
  if (scopeId === null) return <LoadingState />;
  return <SyncStatus scopeId={scopeId} state={state} />;
}

function SyncStatus({ scopeId, state }: { scopeId: string; state: DeviceLinksState }) {
  const chats = state.linkedDeviceChats;
  const waiting = chats?.chats.filter(({ state: { type } }) => type === "waiting") ?? [];
  const closed = (chats?.chats.filter(({ state: { type } }) => type === "closed") ?? []).sort(
    (a, b) => bucketIndex(a) - bucketIndex(b),
  );
  return (
    <div className="devices sync-status" data-testid="sync-status">
      <Summary state={state} />
      <Adding state={state} />
      {waiting.length > 0 && <Waiting scopeId={scopeId} chats={waiting} devices={chats?.devices ?? 0} />}
      {closed.length > 0 && <Closed scopeId={scopeId} chats={closed} />}
      <Messages scopeId={scopeId} imports={state.historyImports} />
    </div>
  );
}

const bucketIndex = ({ state }: LinkedDeviceChat) =>
  state.type === "closed" ? closedBuckets.indexOf(closedBucket(state.reason, state.activation)) : 0;

/** The counts of 7.9.15's head, and Check now. */
function Summary({ state }: { state: DeviceLinksState }) {
  const t = useT();
  const { links } = useWantDeviceLinks();
  const { busy, error, run } = useRun();
  const chats = state.linkedDeviceChats;
  if (chats === null) return <LoadingState />;
  const linked = chats.devices > 0 && hasDeviceGroup(state);
  const lines: { key: string; icon: "tick" | "clock" | "info"; text: string }[] = [];
  if (linked) {
    if (chats.waiting === 0 && chats.closed === 0) lines.push({ key: "all", icon: "tick", text: t("devices.sync-all-here") });
    else if (chats.arrived > 0) lines.push({ key: "arrived", icon: "tick", text: t("devices.sync-arrived", { count: chats.arrived }) });
    if (chats.waiting > 0) lines.push({ key: "waiting", icon: "clock", text: t("devices.sync-waiting", { count: chats.waiting }) });
    if (chats.closed > 0) lines.push({ key: "closed", icon: "info", text: t("devices.closed-chats", { count: chats.closed }) });
  }
  return (
    <section className="sync-summary" data-testid="sync-summary">
      {linked ? (
        <ul className="sync-summary-lines">
          {lines.map(({ key, icon, text }) => (
            <li key={key} data-testid={`sync-${key}`}>
              <Icon name={icon} size={20} />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sync-summary-text" data-testid="sync-not-linked">
          {t("devices.sync-not-linked")}
        </p>
      )}
      {linked && (
        <>
          <div className="device-actions device-actions-row">
            <Button
              size="standard"
              emphasis="secondary"
              icon="clock"
              loading={busy === "check"}
              data-testid="sync-check"
              onClick={() => run("check", links.checkChats)}
            >
              {t("devices.sync-check")}
            </Button>
          </div>
          <p className="device-footnote">{t("devices.sync-check-note")}</p>
        </>
      )}
      <RunError error={error} />
      {state.leftoverChats > 0 && (
        <p className="device-footnote" data-testid="sync-leftover">
          {t("devices.leftover-chats", { count: state.leftoverChats })}
        </p>
      )}
    </section>
  );
}

/** The devices MDK still counts chats for, after a link: the count of the Linked devices row, here too. */
function Adding({ state }: { state: DeviceLinksState }) {
  const t = useT();
  const progress = state.snapshot?.chatProgress ?? [];
  const rows = (state.devices ?? []).flatMap((device) => {
    const line = chatProgress(device, progress, t);
    return line === null ? [] : [{ device, line }];
  });
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="sync-adding" data-testid="sync-adding">
      <SectionHeading id="sync-adding">{t("devices.sync-devices-section")}</SectionHeading>
      {rows.map(({ device, line }) => (
        <ListRow
          key={device.slotIdHex}
          icon={deviceIcon(device)}
          label={deviceName(device, t)}
          subtitle={line}
          data-testid="sync-adding-device"
        />
      ))}
    </section>
  );
}

function Waiting({ scopeId, chats, devices }: { scopeId: string; chats: LinkedDeviceChat[]; devices: number }) {
  const t = useT();
  return (
    <section aria-labelledby="sync-waiting" data-testid="sync-waiting-chats">
      <SectionHeading id="sync-waiting">{t("devices.sync-waiting-section")}</SectionHeading>
      {chats.map((chat) => (
        <ChatRow
          key={chat.groupIdHex}
          scopeId={scopeId}
          groupIdHex={chat.groupIdHex}
          detail={t("devices.sync-waiting-row", { here: chat.devicesHere, devices })}
          testId="sync-waiting-chat"
        />
      ))}
      <p className="device-footnote">{t("devices.sync-waiting-note")}</p>
    </section>
  );
}

function Closed({ scopeId, chats }: { scopeId: string; chats: LinkedDeviceChat[] }) {
  const t = useT();
  return (
    <section aria-labelledby="sync-closed" data-testid="sync-closed-chats">
      <SectionHeading id="sync-closed">{t("devices.sync-closed-section")}</SectionHeading>
      {chats.map(({ groupIdHex, state }) => (
        <ChatRow
          key={groupIdHex}
          scopeId={scopeId}
          groupIdHex={groupIdHex}
          detail={state.type === "closed" ? closedLabel(state.reason, state.activation, t) : ""}
          testId="sync-closed-chat"
        />
      ))}
      <p className="device-footnote">{t("devices.sync-closed-note")}</p>
    </section>
  );
}

/** A chat by the name the chat list gives it. */
function ChatRow({ scopeId, groupIdHex, detail, testId }: { scopeId: string; groupIdHex: string; detail: string; testId: string }) {
  const t = useT();
  const row = useChatRow(scopeId, groupIdHex);
  return (
    <ListRow
      icon={row?.row.conversationKind === "direct" ? "user" : "users"}
      label={row ? titleOf(row, t) : ""}
      subtitle={detail}
      data-testid={testId}
    />
  );
}

/**
 * History another device still brings, and "History may be incomplete": every notice of the account, each dismissed on
 * its own as White Noise does; a chat's notice under the chat's name.
 */
function Messages({ scopeId, imports }: { scopeId: string; imports: DeviceLinksState["historyImports"] }) {
  const t = useT();
  const history = useHistoryNotices(scopeId);
  const receiving = Object.entries(imports).filter(([, state]) => state.type === "receiving");
  if (receiving.length === 0 && history.notices.length === 0) return null;
  return (
    <section aria-labelledby="sync-messages" data-testid="sync-messages">
      <SectionHeading id="sync-messages">{t("devices.sync-messages-section")}</SectionHeading>
      {receiving.map(([groupIdHex, state]) => (
        <ChatRow
          key={groupIdHex}
          scopeId={scopeId}
          groupIdHex={groupIdHex}
          detail={receivingLabel(state, t)}
          testId="sync-receiving"
        />
      ))}
      {history.notices.length > 0 && (
        <div className="sync-notices" data-testid="sync-notices">
          {history.notices.map((notice) => (
            <Notice
              key={notice.noticeId}
              scopeId={scopeId}
              notice={notice}
              dismissing={history.dismissing.has(notice.noticeId)}
              onDismiss={() => void history.dismiss(notice.noticeId)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

const receivingLabel = (state: ChatHistoryImportState, t: ReturnType<typeof useT>) =>
  t(state.type === "receiving" && state.retrying ? "devices.sync-receiving-retrying" : "devices.sync-receiving");

function Notice({
  scopeId,
  notice,
  dismissing,
  onDismiss,
}: {
  scopeId: string;
  notice: HistoryNotice;
  dismissing: boolean;
  onDismiss: () => void;
}) {
  const t = useT();
  return (
    <div className="sync-notice">
      {notice.groupIdHex !== null && <NoticeChat scopeId={scopeId} groupIdHex={notice.groupIdHex} />}
      <HistoryNoticeBanner message={historyMessage(notice.cause, t)} dismissing={dismissing} onDismiss={onDismiss} />
    </div>
  );
}

function NoticeChat({ scopeId, groupIdHex }: { scopeId: string; groupIdHex: string }) {
  const t = useT();
  const row = useChatRow(scopeId, groupIdHex);
  return <p className="sync-notice-chat">{row ? titleOf(row, t) : ""}</p>;
}
