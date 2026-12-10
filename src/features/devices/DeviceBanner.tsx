// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/DeviceAttentionBannerView.swift
// The one device item the chat list shows above the chats, the most urgent first.
import { useApp, useSession } from "../../app/context";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Button, Icon, type IconName } from "../../ui";
import { useAccountExit } from "../settings/account/exit";
import { bannerOf } from "./store";
import { useDeviceLinks } from "./useDeviceLinks";
import "./devices.css";

/** Where the settings keep the devices. */
export const devicesPage = "devices";

/**
 * The banner, when the chat list's one card is it (#409). White Noise also offers "Signed in on another device?" here
 * after a sign-in with the key, which leads to MDK's emoji comparison; devices link by code only (#473).
 */
export function DeviceBanner({ shown }: { shown: boolean }) {
  return shown ? <AttentionBanner /> : null;
}

function AttentionBanner() {
  const t = useT();
  const { links } = useDeviceLinks();
  const { navigation } = useApp();
  const { accounts } = useSession();
  const { commands } = useBackend();
  const { exit } = useAccountExit();
  const banner = bannerOf(links);
  if (!banner) return null;

  const card = (icon: IconName, warning: boolean, title: string, message: string, action: string, onPress: () => void) => (
    <div className={warning ? "device-banner device-banner-warning" : "device-banner"} data-testid="device-banner">
      <Icon name={icon} size={22} />
      <div className="device-banner-text">
        <p className="device-banner-title">{title}</p>
        <p>{message}</p>
      </div>
      <Button size="compact" emphasis="secondary" data-testid="device-banner-action" onClick={onPress}>
        {action}
      </Button>
    </div>
  );
  const openDevices = () => {
    navigation.showSection("settings");
    navigation.select(devicesPage);
  };

  switch (banner.type) {
    case "compromiseWarning":
      return card("shield", true, t("devices.compromise-title"), t("devices.compromise-short"), t("devices.review"), openDevices);
    case "linkRequest":
      return card("link", false, t("devices.wants-to-link"), t("devices.code-only-title"), t("devices.review"), () =>
        links.present({ type: "approve", promptId: banner.promptId }),
      );
    case "otherProfileLinkRequest": {
      const { request } = banner;
      const name = accounts.find(({ accountIdHex }) => accountIdHex === request.accountIdHex)?.displayName ?? "";
      const activate = async (accountIdHex: string) => {
        const { accounts: items } = await unwrap(commands.listAccounts());
        const item = items.find((account) => account.accountIdHex === accountIdHex);
        return item ? exit.activate(item) : false;
      };
      return card(
        "link",
        false,
        t("devices.wants-to-link-profile", { name }),
        t("devices.review-switches-profile"),
        t("devices.review"),
        () => void links.reviewOtherRequest(request, activate),
      );
    }
  }
}
