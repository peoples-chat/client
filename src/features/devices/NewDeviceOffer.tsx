// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (the "Signed in on another device?"
// alert, newDeviceOfferPresented) and Devices/LinkThisDeviceCopy.swift (action, offer)
// On the device whose setup just finished after a sign-in with the key, while the profile has another device: where the
// chats are and how to get them (#422, UI spec U34, board 7.3.7). White Noise asks in an alert over the chat list; here it is
// a screen in place of the chats. White Noise's "Link This iPhone" starts MDK's emoji comparison; devices link by QR code only
// (#473), so it opens Link this device, which shows this device's code for the other device to scan (a join, spike #474).
// Afterwards the chat list's card "Bring your chats over" leads there again, as long as the device is not linked.
import type { ReactNode } from "react";
import { useT } from "../../i18n";
import { Button, Icon } from "../../ui";
import { usePhoneSystem } from "../lock/phoneSystem";
import { bringChatsDue, offersNewDeviceLink } from "./store";
import { useDeviceLinks } from "./useDeviceLinks";
import "./devices.css";

/** The screen while it is offered (once, after the setup), in place of what it wraps. */
export function AfterKeySignIn({ children }: { children: ReactNode }) {
  const { state } = useDeviceLinks();
  // An alert raised over it would wait behind it.
  if (!offersNewDeviceLink(state) || state.unlinked !== null) return children;
  return <NewDeviceOffer />;
}

/** Board 7.3.7: "Link this phone" opens Link this device; "I no longer have that device" goes on to the chats. */
export function NewDeviceOffer() {
  const t = useT();
  const { links } = useDeviceLinks();
  const phone = usePhoneSystem() !== null;
  return (
    <div className="new-device-offer" data-testid="join-offer">
      <main className="new-device-offer-body">
        <span className="new-device-offer-icon">
          <Icon name={phone ? "smartphone" : "computer"} size={40} />
        </span>
        <h1 className="device-status-title">{t("devices.after-key-title")}</h1>
        <p className="device-status-message">{t("devices.after-key-message")}</p>
        <p className="device-status-message">{t("devices.after-key-approve")}</p>
      </main>
      <footer className="new-device-offer-actions">
        <Button data-testid="join-offer-link" onClick={() => links.linkFromNewDeviceOffer()}>
          {t(phone ? "onboarding.link-phone" : "onboarding.link-computer")}
        </Button>
        <Button emphasis="text" data-testid="join-offer-no-device" onClick={() => links.dismissNewDeviceOffer()}>
          {t("devices.after-key-no-device")}
        </Button>
      </footer>
    </div>
  );
}

/** The chat list's card afterwards, while this device is not linked to the profile's other device (U7's order, place 6). */
export function BringChatsCard() {
  const t = useT();
  const { links } = useDeviceLinks();
  return (
    <div className="device-banner bring-chats-card" data-testid="bring-chats-card">
      <Icon name="link" size={22} />
      <div className="device-banner-text">
        <p className="device-banner-title">{t("devices.bring-chats-title")}</p>
        <p>{t("devices.offer-message")}</p>
      </div>
      <div className="bring-chats-actions">
        <Button size="compact" emphasis="text" data-testid="bring-chats-dismiss" onClick={() => links.dismissBringChats()}>
          {t("devices.not-now")}
        </Button>
        <Button size="compact" emphasis="secondary" data-testid="bring-chats-link" onClick={() => links.present({ type: "joinLink" })}>
          {t("devices.offer-action")}
        </Button>
      </div>
    </div>
  );
}

/** Whether the chat list's card is due. */
export function useBringChatsDue(): boolean {
  return bringChatsDue(useDeviceLinks().state);
}
