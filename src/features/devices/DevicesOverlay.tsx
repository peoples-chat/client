// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the device sheets and the unlinked alert of whitenoise-ios/whitenoise-ios/MainView.swift
// (as DeviceLinkStore.Sheet says them), and whitenoise-mac/whitenoise-mac/Features/Devices/DeviceUnlinkMonitor.swift
// (deviceUnlinkAlert)
// Over every screen: follows the active account for the store, presents a request to link wherever the user is, and says
// when another device unlinked this one.
import { useEffect, useState } from "react";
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
import { AddDeviceSheet } from "./AddDeviceSheet";
import { ApprovalSheet } from "./ApprovalSheet";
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
  const [deleting, setDeleting] = useState(false);

  useBackendEvent("deviceUnlinked", ({ accountIdHex }) => links.heardUnlink(accountIdHex));
  useBackendEvent("accountsChanged", () => void links.accountsChanged());
  useEffect(() => void links.remindUnlinked(), [links]);

  const id = state.unlinked;
  if (id === null) return null;
  // MDK's account label is an id; the name is the account list's.
  const account = accounts.find(({ accountIdHex }) => accountIdHex.toLowerCase() === id);

  const remove = async () => {
    if (!account || deleting) return;
    setDeleting(true);
    try {
      const { removed } = await unwrap(backend.commands.removeAccount(account.accountRef));
      if (removed) {
        forgetHiddenMessages(account.accountIdHex);
        clearNicknames(account.accountIdHex);
      }
      await session.refreshAccounts().catch(() => {});
    } catch (error) {
      toasts.error(presentError(t("devices.could-not-delete"), error));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <ConfirmDialog
      key={id}
      title={t("devices.unlinked-title")}
      message={unlinkedMessage(account?.displayName ?? null, t)}
      action={{ label: t("devices.delete-everything"), destructive: true, disabled: !account }}
      cancelLabel={t("devices.later")}
      data-testid="unlinked-notice"
      onConfirm={() => void remove()}
      onClose={() => links.unlinkedAnswered()}
    />
  );
}
