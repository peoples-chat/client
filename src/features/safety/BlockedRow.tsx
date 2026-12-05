// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/PrivacySecuritySettingsView.swift (the Blocked
// Users link inside privacy settings). Layout: the first row of m-privacy and d-settings, "Blocked" with its count.
import { useApp, useNavigation } from "../../app/context";
import { useT } from "../../i18n";
import { ListRow } from "../../ui";
import { useChatScope } from "../chats/useChats";
import { blockedPageId } from "../settings/account/pageIds";
import { useBlockList } from "./blockList";
import { blockedCount } from "./rules";

/** Opens the Blocked page, with back leading to the page this row is on. */
export function BlockedRow() {
  const { state } = useChatScope();
  const scopeId = state.status === "ready" ? (state.data?.scopeId ?? null) : null;
  return scopeId === null ? <Row count={null} /> : <CountedRow key={scopeId} scopeId={scopeId} />;
}

function CountedRow({ scopeId }: { scopeId: string }) {
  const { state } = useBlockList(scopeId);
  // No count until the list came: a 0 that is not known would mislead.
  return <Row count={state.loaded || state.users.length > 0 ? blockedCount(state.users) : null} />;
}

function Row({ count }: { count: number | null }) {
  const t = useT();
  const { navigation } = useApp();
  const { items } = useNavigation();
  return (
    <ListRow
      icon="block"
      label={t("safety.blocked")}
      value={count === null ? undefined : count}
      chevron
      data-testid="settings-blocked"
      onClick={() => navigation.select(blockedPageId, items.settings)}
    />
  );
}
