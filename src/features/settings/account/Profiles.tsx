// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/AccountsView.swift and
// Settings/SettingsView.swift (AccountIdentitySummary, AccountAvatarStack)
import { useEffect, useState } from "react";
import { useActiveScopeId, useApp, useSession } from "../../../app/context";
import type { AccountAttentionState, AccountItem } from "../../../backend/backend";
import { useOptionalBackend } from "../../../backend/context";
import { profilePictureSrc } from "../../../backend/people";
import { useT, userFacingError } from "../../../i18n";
import { Avatar, Badge, Button, ErrorState, Icon, ListRow, LoadingState, Sheet, UnreadBadge } from "../../../ui";
import { useAccountExit } from "./exit";
import { keyMissingAccounts, nameOf, rowStatus, short, switcherAccounts, unreadBadge } from "./rules";
import "./account.css";
import { useAccounts, useAttention } from "./useAccounts";

/**
 * The picture the account's profile names, else its initials. Rust fetches pictures for an active account only, so the
 * list of profiles to choose from, where nobody is active, has initials.
 */
export function AccountAvatar({ account, size }: { account: AccountItem; size: number }) {
  const backend = useOptionalBackend();
  const scopeId = useActiveScopeId();
  const src = backend && scopeId !== null ? profilePictureSrc(backend, scopeId, account.pictureUrl) : null;
  return <Avatar name={nameOf(account)} publicKey={account.accountIdHex} size={size} src={src} />;
}

/** Name and short key, beside the avatar. */
export function AccountSummary({ account, size }: { account: AccountItem; size: number }) {
  return (
    <div className="account-summary" data-testid="account-summary">
      <AccountAvatar account={account} size={size} />
      <div className="account-summary-text">
        <p className="account-summary-name">{nameOf(account)}</p>
        {account.npub && <p className="account-summary-key ui-mono">{short(account.npub)}</p>}
      </div>
    </div>
  );
}

/** Up to three of them, and how many more. */
export function AvatarStack({ accounts }: { accounts: AccountItem[] }) {
  const t = useT();
  return (
    <span className="avatar-stack" aria-hidden="true">
      {accounts.slice(0, 3).map((account) => (
        <AccountAvatar key={account.label} account={account} size={32} />
      ))}
      {accounts.length > 3 && (
        <span className="avatar-stack-more">{t("accountSettings.more-profiles", { count: accounts.length - 3 })}</span>
      )}
    </span>
  );
}

function Marks({ account, active, attention }: { account: AccountItem; active: boolean; attention?: AccountAttentionState }) {
  const t = useT();
  const unread = unreadBadge(attention);
  const status = rowStatus(account, active);
  return (
    <span className="account-marks">
      {attention?.type === "unavailable" && (
        <Icon name="info" size={18} label={t("accountSettings.unread-unavailable")} />
      )}
      {unread !== null && <UnreadBadge count={unread} />}
      {status === "active" && <Icon name="tick" size={20} label={t("accountSettings.current-profile")} />}
      {status === "signedOut" && <Badge text={t("accountSettings.signed-out")} emphasis="neutral" />}
      {status === "readOnly" && <Badge text={t("accountSettings.read-only")} emphasis="neutral" />}
    </span>
  );
}

/** `onChosen` follows a successful choice; `switched` tells whether another profile is the active one now. */
function ProfileRows({
  accounts,
  onChosen,
}: {
  accounts: AccountItem[];
  onChosen: (switched: boolean) => void;
}) {
  const { exit, state } = useAccountExit();
  const { activeAccountRef } = useSession();
  const attention = useAttention();
  return accounts.map((account) => (
    <ListRow
      key={account.label}
      label={nameOf(account)}
      subtitle={account.npub ? short(account.npub) : undefined}
      avatar={<AccountAvatar account={account} size={48} />}
      trailing={
        <Marks
          account={account}
          active={account.label === activeAccountRef}
          attention={attention.get(account.accountIdHex)}
        />
      }
      disabled={state.busy || state.activating !== null}
      data-testid={`profile-${account.accountIdHex}`}
      onClick={() => {
        const switched = account.label !== activeAccountRef;
        void exit.activate(account).then((active) => {
          if (active) onChosen(switched);
        });
      }}
    />
  ));
}

/** The profiles whose key is not on this device. Each leads to signing in, where the key brings it back. */
function KeyMissingRows({ accounts, onSignIn }: { accounts: AccountItem[]; onSignIn: () => void }) {
  const t = useT();
  return keyMissingAccounts(accounts).map((account) => (
    <ListRow
      key={account.label}
      label={nameOf(account)}
      subtitle={t("accountSettings.key-missing")}
      avatar={<AccountAvatar account={account} size={48} />}
      trailing={<Badge text={t("accountSettings.sign-in-again")} emphasis="neutral" />}
      data-testid={`key-missing-${account.accountIdHex}`}
      onClick={onSignIn}
    />
  ));
}

/**
 * The signed-in profiles to choose from, then "Add profile". Opened from the chat list it ends with "Settings", as White
 * Noise's sidebar switcher does (whitenoise-mac/whitenoise-mac/Features/ChatList/SidebarProfileSwitcherView.swift): the
 * picture there was the way to the settings (#529).
 */
export function ProfileSwitcher({ onClose, onSettings }: { onClose: () => void; onSettings?: () => void }) {
  const t = useT();
  const { navigation } = useApp();
  const { exit } = useAccountExit();
  const { activeAccountRef } = useSession();
  const { state } = useAccounts();
  // The chosen row does not jump to the top while the sheet closes.
  const [first] = useState(activeAccountRef);
  return (
    <Sheet title={t("accountSettings.switch-profile")} onClose={onClose} data-testid="switcher">
      {state.status === "ready" && (
        <>
          <ProfileRows
            accounts={switcherAccounts(state.accounts, first)}
            onChosen={(switched) => {
              onClose();
              // Another profile leads to its chats (#518). White Noise stays in the settings (AccountsView.swift).
              if (switched) navigation.showChatList();
            }}
          />
          <KeyMissingRows
            accounts={state.accounts}
            onSignIn={() => {
              onClose();
              exit.addProfile();
            }}
          />
        </>
      )}
      <div className="account-sheet-actions">
        <Button
          icon="user-plus"
          data-testid="switcher-add"
          onClick={() => {
            onClose();
            exit.addProfile();
          }}
        >
          {t("accountSettings.add-profile")}
        </Button>
        {onSettings && (
          <Button
            icon="sliders"
            emphasis="secondary"
            data-testid="switcher-settings"
            onClick={() => {
              onClose();
              onSettings();
            }}
          >
            {t("settings.title")}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

/** Profiles are signed in and none is active: after signing out, the user says who comes next. */
export function ProfileSelection() {
  const t = useT();
  const { session } = useApp();
  const { exit } = useAccountExit();
  const { state, reload } = useAccounts();
  const accounts = state.status === "ready" ? switcherAccounts(state.accounts, null) : [];

  // The session may not know yet: reading the accounts failed when the last one was left.
  const nobody = state.status === "ready" && accounts.length === 0;
  useEffect(() => {
    if (nobody) session.refreshAccounts().catch(() => {});
  }, [session, nobody]);

  return (
    <main className="profile-selection" data-testid="profile-selection">
      <div className="profile-selection-panel">
        <h1>{t("accountSettings.choose-profile")}</h1>
        <p className="profile-selection-hint">{t("accountSettings.choose-profile-hint")}</p>
        {state.status === "loading" && <LoadingState />}
        {state.status === "failed" && (
          <ErrorState
            title={t("accountSettings.could-not-load")}
            message={userFacingError(state.error)}
            onRetry={reload}
          />
        )}
        {nobody && <p className="profile-selection-hint">{t("accountSettings.no-profiles")}</p>}
        <div className="profile-selection-rows">
          <ProfileRows accounts={accounts} onChosen={() => {}} />
          {state.status === "ready" && <KeyMissingRows accounts={state.accounts} onSignIn={exit.addProfile} />}
        </div>
        <div className="account-sheet-actions">
          <Button icon="user-plus" data-testid="selection-add" onClick={exit.addProfile}>
            {t("accountSettings.add-profile")}
          </Button>
        </div>
      </div>
    </main>
  );
}
