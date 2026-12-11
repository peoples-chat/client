// SPDX-License-Identifier: AGPL-3.0-only
// What each part of the shell shows. A feature puts its components here and the shell does the rest.
import { type ComponentType, type ReactNode, useState } from "react";
import { useBackend } from "../backend/context";
import { useLoad } from "../backend/hooks";
import { CallOverlay } from "../features/calls/CallScreen";
import { CallDetailsPane, CallsEmptyPane } from "../features/calls/log/CallDetails";
import { CallLogList, NewCallButton } from "../features/calls/log/CallLog";
import { ChatList } from "../features/chats/ChatList";
import { ChatDetailsSlot } from "../features/chats/details/ChatDetails";
import { ChatPane, ChatsEmptyPane, NoChatOpen } from "../features/chats/ChatPane";
import type { FirstSteps, PaneSteps } from "../features/chats/FirstRun";
import { devicesPage } from "../features/devices/DeviceBanner";
import { DevicesOverlay } from "../features/devices/DevicesOverlay";
import { AfterKeySignIn } from "../features/devices/NewDeviceOffer";
import { PhoneOverlay } from "../features/lock/PhoneOverlay";
import { usePhoneSystem } from "../features/lock/phoneSystem";
import { OutgoingNotices } from "../features/conversation/attach/OutgoingNotices";
import { DesktopIntegration } from "../features/desktop/DesktopIntegration";
import { LocalNotifications } from "../features/notifications/LocalNotifications";
import { AfterSignUp } from "../features/onboarding/BringPeople";
import { Onboarding } from "../features/onboarding/Onboarding";
import { NewChatActionsButton } from "../features/groups/new/NewGroupSheet";
import { ProfileSheet } from "../features/profile/ProfileSheet";
import { AddSomeoneHereSheet } from "../features/profile/AddSomeoneHere";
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
  /**
   * The signed-in app, or a step that a sign-up left before it (#397), or after a sign-in with the key the screen that says
   * where the chats are (#422).
   */
  AfterSignUp?: ComponentType<{ children: ReactNode }>;
  /** A profile opened from a link, over the chats. */
  Profile?: ComponentType<{ npub: string; onClose: () => void }>;
  /** Over all of these, such as a sign-out, which outlives the screen it was started from. */
  Overlay?: ComponentType;
  sections: Record<Section, SectionScreens>;
}

export { ChatsEmptyPane };

/** The linked devices, in the settings. */
function useOpenDevices() {
  const { navigation } = useApp();
  return () => {
    navigation.showSection("settings");
    navigation.select(devicesPage);
  };
}

/**
 * The chats with the first steps of a new profile (#396): "Invite" makes a new invite link, for the share sheet on a phone
 * and in "Invite people" on a computer (#393); "Share again" hands on the link that is out; "Add someone who is here" opens
 * that screen with a one-time invite in its code (#392); and "Use peoples.chat on your computer", on a phone only, opens
 * the linked devices.
 */
function Chats({ collapsed }: { collapsed: boolean }) {
  const phone = usePhoneSystem() !== null;
  const oneColumn = useLayout().columns === 1;
  const invites = useInvites();
  const inviting = useInviteDialog();
  const openDevices = useOpenDevices();
  const [adding, setAdding] = useState(false);
  const firstSteps: FirstSteps = {
    invite: () => (oneColumn ? void invites.share(null) : inviting.open()),
    shareAgain: (invite) => (oneColumn ? void invites.shareAgain(invite) : inviting.show(invite)),
    addSomeone: () => setAdding(true),
    ...(phone && { linkDevice: openDevices }),
  };
  return (
    <>
      <ChatList collapsed={collapsed} firstSteps={firstSteps} />
      {inviting.dialog}
      {adding && <AddSomeoneHereSheet mode="invite" onClose={() => setAdding(false)} />}
    </>
  );
}

/**
 * A computer's pane with no chat open (7.1.12): while the note to self is the only chat, "Copy my invite link" and "Show
 * my code" open "Invite people" with a new link (#393), the first copying it too, and "Link my phone" the linked devices.
 */
function NoChatOpenPane() {
  const inviting = useInviteDialog();
  const openDevices = useOpenDevices();
  const steps: PaneSteps = { copyLink: () => inviting.open(true), showCode: () => inviting.open(), linkPhone: openDevices };
  return (
    <>
      <NoChatOpen steps={steps} />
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
  const { version } = state.data;
  return (
    <p className="version" data-testid="version">
      {t("settings.version", { version })}
    </p>
  );
}

/** With "I have my other device here" beside the key (docs/device-linking-protocol.md). */
function AppOnboarding() {
  return <Onboarding linksDevices />;
}

export const appScreens: Screens = {
  Onboarding: AppOnboarding,
  ProfileSelection,
  AfterSignUp: ({ children }) => (
    <AfterSignUp>
      <AfterKeySignIn>{children}</AfterKeySignIn>
    </AfterSignUp>
  ),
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
    chats: { List: Chats, ListActions: NewChatActionsButton, Pane: ChatPane, Details: ChatDetailsSlot, EmptyPane: NoChatOpenPane, collapsible: true },
    calls: { List: CallLogList, ListActions: NewCallButton, Pane: CallDetailsPane, EmptyPane: CallsEmptyPane },
    settings: { List: () => <SettingsHome footer={<Version />} />, Pane: SettingsPane, EmptyPane: SettingsEmptyPane },
  },
};
