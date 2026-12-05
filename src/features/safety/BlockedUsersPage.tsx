// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/BlockedUsersView.swift (BlockedUsersView,
// BlockedUserRow) and Core/BlockedUsersModel.swift (BlockedUsersPresentation.rows). Layout: the Blocked row of m-privacy
// The people the active account blocked. A row opens the person's profile, which has the block control; Unblock beside it
// is the shortcut.
import { useCallback, useState } from "react";
import { useApp } from "../../app/context";
import type { BlockedUser } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLoad } from "../../backend/hooks";
import { useT, userFacingError } from "../../i18n";
import { Avatar, Button, ErrorState, LoadingState } from "../../ui";
import { type ChatScope, useChatScope } from "../chats/useChats";
import { npubOf } from "../conversation/messages/bech32";
import { personLines, usableName } from "../people/identity";
import { nicknameOf, useNicknames } from "../profile/nicknames";
import { BlockDialog, BlockError } from "./Block";
import { type BlockList, useBlockList } from "./blockList";
import { type BlockedRow, blockedRows } from "./rules";
import "./safety.css";

export function BlockedUsersPage() {
  const t = useT();
  const { state, reload } = useChatScope();
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") {
    return <ErrorState title={t("safety.blocked-users")} message={userFacingError(state.error)} onRetry={reload} />;
  }
  return state.data && <Blocked key={state.data.scopeId} scope={state.data} />;
}

/** The names this device knows, without the network. A name that cannot be read is no reason to hide a row. */
function useNames(users: readonly BlockedUser[]) {
  const { commands } = useBackend();
  const ids = [...new Set(users.map(({ publicKey }) => publicKey.toLowerCase()))].slice(0, 100).join();
  const { state } = useLoad(
    useCallback(async () => {
      if (ids === "") return new Map<string, string | null>();
      const identities = await unwrap(commands.cachedIdentities(ids.split(",")));
      return new Map(identities.map(({ requestedId, resolvedName }) => [requestedId, usableName(resolvedName)]));
    }, [commands, ids]),
  );
  useNicknames();
  const known = state.status === "ready" ? state.data : null;
  return (accountIdHex: string) => nicknameOf(accountIdHex) ?? known?.get(accountIdHex) ?? null;
}

function Blocked({ scope }: { scope: ChatScope }) {
  const t = useT();
  const { list, state } = useBlockList(scope.scopeId);
  const nameOf = useNames(state.users);
  const [unblocking, setUnblocking] = useState<string | null>(null);
  const rows = blockedRows(state.users, nameOf);
  // What was known stays while the list is read again.
  const shows = state.loaded || state.users.length > 0;
  return (
    <div className="blocked-users" data-testid="blocked-users">
      {state.error !== null && <BlockError list={list} error={state.error} busy={state.saving !== null} />}
      {shows ? (
        <>
          {rows.length === 0 ? (
            <p className="blocked-empty" role="status" data-testid="no-blocked">
              {t("safety.no-blocked")}
            </p>
          ) : (
            <ul className="blocked-list" aria-label={t("safety.blocked-users")}>
              {rows.map((row) => (
                <BlockedUserRow key={row.accountIdHex} row={row} list={list} onUnblock={setUnblocking} />
              ))}
            </ul>
          )}
          <p className="safety-footer">{t("safety.block-explained")}</p>
        </>
      ) : (
        state.error === null && <LoadingState />
      )}
      {unblocking !== null && (
        <BlockDialog
          blocking={false}
          team={false}
          onUnblock={() => void list.setBlocked(false, unblocking)}
          onClose={() => setUnblocking(null)}
        />
      )}
    </div>
  );
}

function BlockedUserRow({ row, list, onUnblock }: { row: BlockedRow; list: BlockList; onUnblock: (id: string) => void }) {
  const t = useT();
  const { navigation } = useApp();
  const state = list.state();
  const npub = npubOf(row.accountIdHex);
  const { title, npub: second } = personLines(row.name, npub);
  // The change is under way: the row says so, as the button is no use then.
  const isUnblocking = state.saving?.accountIdHex === row.accountIdHex;
  return (
    <li className="blocked-row" data-testid="blocked-row">
      <button
        type="button"
        className="blocked-person"
        aria-haspopup="dialog"
        data-testid="blocked-person"
        onClick={() => navigation.presentProfile(npub)}
      >
        <Avatar name={title} publicKey={row.accountIdHex} size={40} />
        <span className="blocked-text">
          <span className="blocked-name">{title}</span>
          <span className="blocked-key">{isUnblocking ? t("safety.unblocking") : second}</span>
        </span>
      </button>
      <Button
        size="compact"
        emphasis="secondary"
        disabled={!list.canMutate(row.accountIdHex) || state.uncertain !== null}
        loading={isUnblocking}
        data-testid="unblock"
        onClick={() => onUnblock(row.accountIdHex)}
      >
        <span aria-hidden="true">{t("safety.unblock")}</span>
        <span className="ui-visually-hidden">{t("safety.unblock-of", { name: title })}</span>
      </Button>
    </li>
  );
}
