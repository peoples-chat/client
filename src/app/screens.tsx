// SPDX-License-Identifier: AGPL-3.0-only
// What each part of the shell shows. A feature puts its components here and the shell does the rest.
import type { ComponentType } from "react";
import { useBackend } from "../backend/context";
import { useLoad } from "../backend/hooks";
import { ChatList } from "../features/chats/ChatList";
import { ChatPane, ChatsEmptyPane, NoChatOpen } from "../features/chats/ChatPane";
import { DevicesOverlay } from "../features/devices/DevicesOverlay";
import { PhoneOverlay } from "../features/lock/PhoneOverlay";
import { DesktopIntegration } from "../features/desktop/DesktopIntegration";
import { LocalNotifications } from "../features/notifications/LocalNotifications";
import { Onboarding } from "../features/onboarding/Onboarding";
import { GroupDetails } from "../features/groups/details/GroupDetails";
import { NewChatActionsButton } from "../features/groups/new/NewGroupSheet";
import { ProfileSheet } from "../features/profile/ProfileSheet";
import { AccountOverlay } from "../features/settings/account/AccountOverlay";
import { ProfileSelection } from "../features/settings/account/Profiles";
import { SettingsEmptyPane, SettingsHome, SettingsPane } from "../features/settings/account/SettingsHome";
import { DiagnosticsQuestion } from "../features/settings/system/DiagnosticsPrompt";
import { useT, userFacingError } from "../i18n";
import { useLayout } from "../shell/layout";
import { Button, EmptyState } from "../ui";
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

function NoCalls() {
  const t = useT();
  return <EmptyState icon="phone" title={t("calls.empty")} />;
}

/** On a desktop the pane says it, so that the window says it once. */
const onlyOnPhone = (Empty: ComponentType) =>
  function EmptyList() {
    return useLayout().columns === 1 ? <Empty /> : null;
  };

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

export const appScreens: Screens = {
  Onboarding,
  ProfileSelection,
  Profile: ProfileSheet,
  Overlay: () => (
    <>
      <AccountOverlay />
      <PhoneOverlay />
      <DesktopIntegration />
      <DevicesOverlay />
      <DiagnosticsQuestion />
      <LocalNotifications />
    </>
  ),
  sections: {
    chats: { List: ChatList, ListActions: NewChatActionsButton, Pane: ChatPane, Details: GroupDetails, EmptyPane: NoChatOpen, collapsible: true },
    calls: { List: onlyOnPhone(NoCalls), EmptyPane: NoCalls },
    settings: { List: () => <SettingsHome footer={<Version />} />, Pane: SettingsPane, EmptyPane: SettingsEmptyPane },
  },
};
