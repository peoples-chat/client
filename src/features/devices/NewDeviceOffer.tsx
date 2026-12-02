// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (the "Signed in on another device?"
// alert) and Devices/LinkThisDeviceCopy.swift (action, offer)
// On the chat list of the device whose setup just finished: offers to link it to the user's other device.
import { useT } from "../../i18n";
import { ConfirmDialog } from "../../ui";
import { offersNewDeviceLink } from "./store";
import { useDeviceLinks } from "./useDeviceLinks";

export function NewDeviceOffer() {
  const t = useT();
  const { links, state } = useDeviceLinks();
  // An alert raised under another one would be lost behind it.
  if (!offersNewDeviceLink(state) || state.unlinked !== null) return null;
  return (
    <ConfirmDialog
      title={t("devices.offer-title")}
      message={t("devices.offer-message")}
      action={{ label: t("devices.offer-action") }}
      cancelLabel={t("devices.not-now")}
      data-testid="new-device-offer"
      onConfirm={() => links.linkFromNewDeviceOffer()}
      onClose={() => links.dismissNewDeviceOffer()}
    />
  );
}
