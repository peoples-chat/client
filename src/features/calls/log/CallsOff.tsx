// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. While calls are off on this device (#508), the Calls section says so in place of the log,
// and leads to Developer tools, where they are turned on.
import { useApp } from "../../../app/context";
import { useT } from "../../../i18n";
import { Button, EmptyState } from "../../../ui";
import { openSettingsPage } from "../../settings/account/pageIds";

export function CallsOff() {
  const t = useT();
  const { navigation } = useApp();
  return (
    <div className="calls-off" data-testid="calls-off">
      <EmptyState
        icon="phone"
        title={t("calls.off-title")}
        action={
          <Button size="compact" data-testid="calls-off-open-developer" onClick={() => openSettingsPage(navigation, "developer")}>
            {t("calls.off-open")}
          </Button>
        }
      >
        {t("calls.off-text")}
      </EmptyState>
    </div>
  );
}
