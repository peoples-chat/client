// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/AddDeviceView.swift. Layout: m-device-link
// On a device that has the chats: what to do on the new one. The new device asks to link; its request takes this sheet's
// place when it comes.
import { useApp } from "../../app/context";
import { useT } from "../../i18n";
import { Button, Sheet, Spinner } from "../../ui";
import { keysPageId, openSettingsPage } from "../settings/account/pageIds";
import { StatusHeader, Steps } from "./LinkParts";
import { useDeviceLinks } from "./useDeviceLinks";

export function AddDeviceSheet() {
  const t = useT();
  const { links } = useDeviceLinks();
  const { navigation } = useApp();
  return (
    <Sheet title={t("devices.add-device")} onClose={() => links.sheetDismissed()} data-testid="add-device-sheet">
      <div className="device-flow">
        <StatusHeader icon="link" title={t("devices.add-device")} message={t("devices.add-message")} />
        <Steps steps={[t("devices.add-step-1"), t("devices.add-step-2"), t("devices.add-step-3")]} />
        <Button
          emphasis="secondary"
          size="standard"
          icon="key"
          data-testid="show-keys"
          onClick={() => {
            links.sheetDismissed();
            openSettingsPage(navigation, keysPageId);
          }}
        >
          {t("devices.show-keys")}
        </Button>
        <p className="device-waiting" role="status" data-testid="waiting-request">
          <Spinner />
          <span>{t("devices.waiting-request")}</span>
        </p>
        <p className="device-note device-centered">{t("devices.up-to-date")}</p>
      </div>
    </Sheet>
  );
}
