// SPDX-License-Identifier: AGPL-3.0-only
// What each part of the shell shows. A feature puts its components here and the shell does the rest.
import type { ComponentType } from "react";
import { useBackend } from "../backend/context";
import { useLoad } from "../backend/hooks";
import { CallOverlay } from "../features/calls/CallScreen";
import { CallDetailsPane, CallsEmptyPane } from "../features/calls/log/CallDetails";
import { CallLogList, NewCallButton } from "../features/calls/log/CallLog";
import { ChatList } from "../features/chats/ChatList";
import { ChatDetailsSlot } from "../features/chats/details/ChatDetails";
import { ChatPane, ChatsEmptyPane, NoChatOpen } from "../features/chats/ChatPane";
import type { FirstSteps } from "../features/chats/FirstRun";
import { devicesPage } from "../features/devices/DeviceBanner";
import { DevicesOverlay } from "../features/devices/DevicesOverlay";
import { PhoneOverlay } from "../features/lock/PhoneOverlay";
import { usePhoneSystem } from "../features/lock/phoneSystem";
import { OutgoingNotices } from "../features/conversation/attach/OutgoingNotices";
import { DesktopIntegration } from "../features/desktop/DesktopIntegration";
import { LocalNotifications } from "../features/notifications/LocalNotifications";
import { Onboarding } from "../features/onboarding/Onboarding";
import { NewChatActionsButton } from "../features/groups/new/NewGroupSheet";
import { ProfileSheet } from "../features/profile/ProfileSheet";
import { useInviteDialog } from "../features/profile/InviteDialog";
import { useInvites } from "../features/profile/useInvites";
import { useLayout } from "../shell/layout";
import { AccountOverlay } from "../features/settings/account/AccountOverlay";
import { ProfileSelection } from "../features/settings/account/Profiles";
import { SettingsEmptyPane, SettingsHome, SettingsPane } from "../features/settings/account/SettingsHome";
import { useT, userFacingError } from "../i18n";
import { Button } from "../ui";
import { useApp } from "./context";
import type { Section } from "./navigation";

export interface SectionScreens {
  /** `collapsed` is the avatar-only form; only asked for with `collapsible`. */
  List: ComponentType<{ collapsed: boolean }>;
  /** Buttons beside the list's title, such as New chat. */
  ListActions?: ComponentType;
  /** What `navigation.select(id)` opens. It starts with a <PaneHeader>. */
  Pane?: ComponentType<{ id: string }>;
  /** What `navigation.setDetails(true)` opens beside it. It starts with a <DetailsHeader>. */
  Details?: ComponentType<{ id: string }>;
  /** The pane of a desktop with nothing open. */
  EmptyPane?: ComponentType;
  /** Whether the list can be dragged to its avatar-only form. */
  collapsible?: boolean;
}

export interface Screens {
  /** Nobody is signed in. */
  Onboarding?: ComponentType;
  /** Somebody is, and the user has to say who. */
  ProfileSelection?: ComponentType;
  /** A profile opened from a link, over the chats. */
  Profile?: ComponentType<{ npub: string; onClose: () => void }>;
  /** Over all of these, such as a sign-out, which outlives the screen it was started from. */
  Overlay?: ComponentType;
  sections: Record<Section, SectionScreens>;
}

export { ChatsEmptyPane };

/**
 * The chats with the first steps of a new account (m-chats-first): "Invite" makes a new invite link, for the share sheet
 * on a phone and in "Invite people" on a computer (#393), and "Link your computer", on a phone only, opens the linked
 * devices.
 */
function Chats({ collapsed }: { collapsed: boolean }) {
  const { navigation } = useApp();
  const phone = usePhoneSystem() !== null;
  const oneColumn = useLayout().columns === 1;
  const invites = useInvites();
  const inviting = useInviteDialog();
  const firstSteps: FirstSteps = {
    invite: () => (oneColumn ? void invites.share(null) : inviting.open()),
    ...(phone && {
      linkDevice: () => {
        navigation.showSection("settings");
        navigation.select(devicesPage);
      },
    }),
  };
  return (
    <>
      <ChatList collapsed={collapsed} firstSteps={firstSteps} />
      {inviting.dialog}
    </>
  );
}

function Version() {
  const t = useT();
  const { state, reload } = useLoad(useBackend().commands.appInfo);
  if (state.status === "loading") {
    return (
      <p className="version" role="status" data-testid="version-loading">
        {t("ui.loading")}
      </p>
    );
  }
  if (state.status === "failed") {
    return (
      <div className="version" data-testid="version-failed">
        <p role="alert">{userFacingError(state.error)}</p>
        <Button emphasis="secondary" size="compact" data-testid="version-retry" onClick={reload}>
          {t("ui.retry")}
        </Button>
      </div>
    );
  }
  const { version, mdkVersion } = state.data;
  return (
    <p className="version" data-testid="version">
      {t("settings.version", { version, mdkVersion })}
    </p>
  );
}

/** With "Link to my other device" beside the key (docs/device-linking-protocol.md). */
function AppOnboarding() {
  return <Onboarding linksDevices />;
}

export const appScreens: Screens = {
  Onboarding: AppOnboarding,
  ProfileSelection,
  Profile: ProfileSheet,
  Overlay: () => (
    <>
      <AccountOverlay />
      <PhoneOverlay />
      <DesktopIntegration />
      <OutgoingNotices />
      <DevicesOverlay />
      <LocalNotifications />
      <CallOverlay />
    </>
  ),
  sections: {
    chats: { List: Chats, ListActions: NewChatActionsButton, Pane: ChatPane, Details: ChatDetailsSlot, EmptyPane: NoChatOpen, collapsible: true },
    calls: { List: CallLogList, ListActions: NewCallButton, Pane: CallDetailsPane, EmptyPane: CallsEmptyPane },
    settings: { List: () => <SettingsHome footer={<Version />} />, Pane: SettingsPane, EmptyPane: SettingsEmptyPane },
  },
};
