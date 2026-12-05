// SPDX-License-Identifier: AGPL-3.0-only
// A page about the active account: it waits for the account's scope, and starts over with another account, as White Noise's
// screens reload with `.task(id: appState.activeAccountRef)`.
import type { ReactNode } from "react";
import { useT, userFacingError } from "../../../i18n";
import { ErrorState, LoadingState } from "../../../ui";
import { type ChatScope, useChatScope } from "../../chats/useChats";

export function Scoped({ children }: { children: (scope: ChatScope) => ReactNode }) {
  const t = useT();
  const { state, reload } = useChatScope();
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") {
    return <ErrorState title={t("systemSettings.could-not-load")} message={userFacingError(state.error)} onRetry={reload} />;
  }
  return state.data && <div key={state.data.scopeId}>{children(state.data)}</div>;
}
