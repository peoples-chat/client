// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/AccountsView.swift and
// Settings/SettingsView.swift (AccountIdentitySummary, AccountAvatarStack)
import { useEffect, useRef } from "react";
import { useActiveScopeId, useApp, useSession } from "../../../app/context";
import type { AccountAttentionEntry, AccountItem } from "../../../backend/backend";
import { useOptionalBackend } from "../../../backend/context";
import { profilePictureSrc } from "../../../backend/people";
import { useT, userFacingError } from "../../../i18n";
import { Avatar, Badge, Button, ErrorState, Icon, ListRow, LoadingState, Sheet, UnreadBadge } from "../../../ui";
import { useAccountExit } from "./exit";
import { nameOf, short } from "./rules";
import "./account.css";
import { type ProfileRow, useAccounts, useAttention } from "./useAccounts";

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

function Marks({ mark, attention }: { mark: ProfileRow["mark"]; attention?: AccountAttentionEntry }) {
  const t = useT();
  return (
    <span className="account-marks">
      {attention?.state.type === "unavailable" && (
        <Icon name="info" size={18} label={t("accountSettings.unread-unavailable")} />
      )}
      {attention?.rowCount != null && <UnreadBadge count={attention.rowCount} />}
      {mark === "active" && <Icon name="tick" size={20} label={t("accountSettings.current-profile")} />}
      {mark === "readOnly" && <Badge text={t("accountSettings.read-only")} emphasis="neutral" />}
    </span>
  );
}

/** `onChosen` follows a successful choice; `switched` tells whether another profile is the active one now. */
function ProfileRows({ rows, onChosen }: { rows: ProfileRow[]; onChosen: (switched: boolean) => void }) {
  const { exit, state } = useAccountExit();
  const { activeAccountRef } = useSession();
  const attention = useAttention();
  return rows.map(({ account, mark }) => (
    <ListRow
      key={account.label}
      label={nameOf(account)}
      subtitle={account.npub ? short(account.npub) : undefined}
      avatar={<AccountAvatar account={account} size={50} />}
      trailing={
        <Marks mark={mark} attention={attention.accounts.get(account.accountIdHex)} />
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
  return accounts.map((account) => (
    <ListRow
      key={account.label}
      label={nameOf(account)}
      subtitle={t("accountSettings.key-missing")}
      avatar={<AccountAvatar account={account} size={50} />}
      trailing={<Badge text={t("accountSettings.sign-in-again")} emphasis="neutral" />}
      data-testid={`key-missing-${account.accountIdHex}`}
      onClick={onSignIn}
    />
  ));
}

/** The rows in the order they were first shown: the chosen one does not jump to the top while the sheet closes. */
function useKeptOrder(rows: ProfileRow[]): ProfileRow[] {
  const order = useRef<string[]>([]);
  if (order.current.length === 0) order.current = rows.map(({ account }) => account.label);
  const place = (row: ProfileRow) => {
    const index = order.current.indexOf(row.account.label);
    return index < 0 ? order.current.length : index;
  };
  return [...rows].sort((one, other) => place(one) - place(other));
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
  const { state } = useAccounts();
  const rows = useKeptOrder(state.status === "ready" ? state.profiles.signedIn : []);
  return (
    <Sheet title={t("accountSettings.switch-profile")} onClose={onClose} data-testid="switcher">
      {state.status === "ready" && (
        <>
          <ProfileRows
            rows={rows}
            onChosen={(switched) => {
              onClose();
              // Another profile leads to its chats (#518). White Noise stays in the settings (AccountsView.swift).
              if (switched) navigation.showChatList();
            }}
          />
          <KeyMissingRows
            accounts={state.profiles.keyMissing}
            onSignIn={() => {
              onClose();
              exit.addProfile();
            }}
          />
        </>
      )}
      <div className="account-sheet-actions">
        <Button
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
  const rows = state.status === "ready" ? state.profiles.signedIn : [];

  // The session may not know yet: reading the accounts failed when the last one was left.
  const nobody = state.status === "ready" && rows.length === 0;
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
          <ProfileRows rows={rows} onChosen={() => {}} />
          {state.status === "ready" && (
            <KeyMissingRows accounts={state.profiles.keyMissing} onSignIn={exit.addProfile} />
          )}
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
