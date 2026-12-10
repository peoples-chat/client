// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the device sheets and the unlinked alert of whitenoise-ios/whitenoise-ios/MainView.swift
// (as DeviceLinkStore.Sheet says them), and whitenoise-mac/whitenoise-mac/Features/Devices/DeviceUnlinkMonitor.swift
// (deviceUnlinkAlert), with Delete Everything as whitenoise-mac/whitenoise-mac/ContentView.swift (onRemove) and
// Core/AccountExit.swift (removeUnlinkedAccount) do it
// Over every screen: follows the active account for the store, presents a request to link wherever the user is, and says
// when another device unlinked this one.
import { useEffect, useRef } from "react";
import { useApp, useSession } from "../../app/context";
import { resolvePresentation } from "../../app/session";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { presentError, useT } from "../../i18n";
import { ConfirmDialog, toasts } from "../../ui";
import { useChatScope } from "../chats/useChats";
import { forgetHiddenMessages } from "../conversation/actions/hiddenMessages";
import { clearNicknames } from "../profile/nicknames";
import { useAccountExit } from "../settings/account/exit";
import { wipeReport } from "../settings/account/wipeReport";
import { AddDeviceSheet } from "./AddDeviceSheet";
import { ApprovalSheet } from "./ApprovalSheet";
import { CodeLinkSheet } from "./CodeLinkSheet";
import { LinkSummarySheet } from "./LinkSummary";
import { NewDeviceLinkSheet } from "./NewDeviceLinkSheet";
import { unlinkedMessage } from "./presentation";
import { useActiveAccountIdHex, useDeviceLinks } from "./useDeviceLinks";

export function DevicesOverlay() {
  const session = useSession();
  const presentation = resolvePresentation(session);
  return (
    <>
      {presentation === "main" && <ActiveAccount />}
      {presentation !== "bootstrap" && presentation !== "failed" && <Unlinked />}
    </>
  );
}

function ActiveAccount() {
  const { links, state } = useDeviceLinks();
  const { accounts } = useSession();
  const active = useActiveAccountIdHex();
  const signedIn = accounts.filter(({ signedOut }) => !signedOut).map(({ accountIdHex }) => accountIdHex);
  const order = signedIn.join();

  useBackendEvent("devicesChanged", ({ accountIdHex: id, part }) => void links.changed(id, part));
  useEffect(() => {
    void links.follow(active, order === "" ? [] : order.split(","));
  }, [links, active, order]);

  return (
    <>
      {active !== null && state.wanted === active && <Scope />}
      <Sheets />
    </>
  );
}

/** Opens the active account's scope for the store, as the screens do, and follows it. */
function Scope() {
  const { links } = useDeviceLinks();
  const { state: scope } = useChatScope();
  const data = scope.status === "ready" ? scope.data : null;
  const scopeId = data?.scopeId ?? null;
  const accountIdHex = data?.accountIdHex ?? null;
  useEffect(() => {
    void links.bind(scopeId === null || accountIdHex === null ? null : { scopeId, accountIdHex });
  }, [links, scopeId, accountIdHex]);
  // Another screen's account is not this one's: the store goes with the account that is open.
  useEffect(() => () => void links.bind(null), [links]);
  return null;
}

function Sheets() {
  const { state } = useDeviceLinks();
  switch (state.sheet?.type) {
    case "approve":
      return <ApprovalSheet key={state.sheet.promptId} promptId={state.sheet.promptId} />;
    case "linkThisDevice":
      return <NewDeviceLinkSheet />;
    case "addDevice":
      return <AddDeviceSheet />;
    case "codeLink":
      return <CodeLinkSheet />;
    case "linkSummary":
      return <LinkSummarySheet />;
    default:
      return null;
  }
}

/** "This device was unlinked", one at a time, also at each start while such a profile is still here. */
function Unlinked() {
  const t = useT();
  const backend = useBackend();
  const { session } = useApp();
  const { accounts } = useSession();
  const { links, state } = useDeviceLinks();
  const { exit } = useAccountExit();
  /** The profiles being deleted: a second press waits for the first answer. */
  const deleting = useRef(new Set<string>());

  useBackendEvent("deviceUnlinked", ({ accountIdHex }) => links.heardUnlink(accountIdHex));
  useBackendEvent("accountsChanged", () => void links.accountsChanged());
  useEffect(() => void links.remindUnlinked(), [links]);

  const id = state.unlinked;
  if (id === null) return null;
  // MDK's account label is an id; the name is the account list's.
  const account = accounts.find(({ accountIdHex }) => accountIdHex.toLowerCase() === id);

  /**
   * The notice is gone while this runs. When the profile did not go, it says why and the notice comes back, so Delete
   * Everything can be tried again; when it went, the wipe's report says what was left undone.
   */
  const remove = async (accountIdHex: string) => {
    if (deleting.current.has(accountIdHex)) return;
    deleting.current.add(accountIdHex);
    try {
      // As the back end has it now: the session's list may be older.
      const { accounts: listed } = await unwrap(backend.commands.listAccounts());
      const item = listed.find((it) => it.accountIdHex.toLowerCase() === accountIdHex);
      // Already gone: there is nothing left to delete.
      if (!item) return;
      const { removed, outcome } = await unwrap(backend.commands.removeAccount(item.label));
      if (!removed) {
        toasts.error({ title: t("devices.could-not-delete"), message: t("accountSettings.data-remains") });
        links.presentUnlinked(accountIdHex);
        return;
      }
      forgetHiddenMessages(item.accountIdHex);
      clearNicknames(item.accountIdHex);
      links.retireUnlinked(accountIdHex);
      const refreshed = await session.refreshAccounts().then(
        () => [],
        () => [{ subject: null, kind: "accountRefresh" } as const],
      );
      exit.showReport(wipeReport(outcome, refreshed));
    } catch (error) {
      toasts.error(presentError(t("devices.could-not-delete"), error));
      links.presentUnlinked(accountIdHex);
    } finally {
      deleting.current.delete(accountIdHex);
    }
  };

  return (
    <ConfirmDialog
      key={id}
      title={t("devices.unlinked-title")}
      message={unlinkedMessage(account?.displayName ?? null, t)}
      action={{ label: t("devices.delete-everything"), destructive: true }}
      cancelLabel={t("devices.later")}
      data-testid="unlinked-notice"
      onConfirm={() => void remove(id)}
      onClose={() => links.unlinkedAnswered()}
    />
  );
}
