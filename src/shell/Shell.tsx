// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift and
// whitenoise-ios/whitenoise-ios/MainView.swift
// The frame every screen sits in: a stack with a tab bar on a phone; rail, list, pane and details on a desktop.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useActiveAccount, useActiveScopeId, useApp, useNavigation } from "../app/context";
import { backStepsOf, depthOf, levelOf, type Section } from "../app/navigation";
import type { Screens } from "../app/screens";
import { useBackend } from "../backend/context";
import { profilePictureSrc } from "../backend/people";
import { RadioLights } from "../features/radio/chat";
import { useRadioNight, useVeil } from "../features/radio/veil";
import { ProfileSwitcher } from "../features/settings/account/Profiles";
import { backgroundUnread } from "../features/settings/account/rules";
import { useAttention } from "../features/settings/account/useAccounts";
import { useT } from "../i18n";
import { Avatar, BackButton, ErrorBoundary, ErrorState, Icon, type IconName, UnreadBadge, unreadLabel } from "../ui";
import { createChatListWidth, drawnWidth, isCollapsed } from "./chatListWidth";
import { DetailsHeader, PaneHeader } from "./headers";
import { ListResizer } from "./ListResizer";
import { LayoutContext, layoutFor, useLayout, useWindowWidth } from "./layout";
import "./Shell.css";
import { useHistoryDepth } from "./useHistoryDepth";
import { useScreenFocus } from "./useScreenFocus";

const sectionIcons: Record<Section, IconName> = { chats: "message", calls: "phone", settings: "sliders" };

export function Shell({ screens }: { screens: Screens }) {
  const t = useT();
  const { navigation } = useApp();
  const state = useNavigation();
  const night = useRadioNight();
  const veil = useVeil();
  const { section, listVisible, pendingChat } = state;
  const { List, ListActions, Pane, Details, EmptyPane, collapsible = false } = screens.sections[section];

  const [listWidth] = useState(() => createChatListWidth());
  const width = drawnWidth(useSyncExternalStore(listWidth.subscribe, listWidth.width), collapsible);
  const layout = layoutFor(useWindowWidth(), listVisible ? width : 0);
  const phone = layout.columns === 1;
  const collapsed = !phone && isCollapsed(width);

  const item = Pane ? state.items[section] : null;
  const showsDetails = item !== null && Details !== undefined && levelOf(state) === "details";
  const showsList = phone ? item === null : listVisible;
  const showsPane = !showsDetails || layout.detailsBeside;

  const shell = useRef<HTMLDivElement>(null);
  const depth = phone ? depthOf(state) : 0;
  const screen = showsDetails ? "details" : phone && showsList ? "list" : "pane";
  useScreenFocus(shell, phone ? depth : showsDetails ? 1 : 0, screen, layout.columns);
  useHistoryDepth(phone ? backStepsOf(state) : 0, navigation.back);

  // A chat asked for while the app was starting, or by a notification.
  useEffect(() => {
    if (pendingChat) navigation.openPendingChat();
  }, [navigation, pendingChat]);

  const sectionButton = (target: Section, place: "rail" | "tab") => {
    const label = t(`${target}.title`);
    return (
      <button
        type="button"
        className={`${place}-item`}
        aria-label={label}
        aria-current={section === target ? "page" : undefined}
        data-testid={`${place}-${target}`}
        onClick={() => navigation.showSection(target)}
      >
        <span className={`${place}-icon`}>
          <Icon name={sectionIcons[target]} size={place === "tab" ? 36 : 28} />
        </span>
        {place === "tab" && <span>{label}</span>}
      </button>
    );
  };

  return (
    <LayoutContext value={layout}>
      <div ref={shell} className="shell" data-radio={night || undefined} data-testid="shell" data-section={section} data-columns={layout.columns}>
        {!phone && (
          <nav className="rail" aria-label={t("nav.sections")} data-testid="rail">
            {sectionButton("chats", "rail")}
            {sectionButton("calls", "rail")}
            <span className="rail-spacer" />
            {/* The revised d-chats: the avatar is the only way to the profile and settings, ringed while they are open. */}
            <OwnAvatar label={t("nav.settings-and-profile")} testId="rail-profile" current={section === "settings"} />
          </nav>
        )}

        <div
          className="list"
          role={phone ? "main" : "complementary"}
          aria-label={t(`${section}.title`)}
          hidden={!showsList}
          tabIndex={-1}
          data-screen="list"
          data-testid="list"
          data-collapsed={collapsed || undefined}
          style={phone ? undefined : { flexBasis: width }}
        >
          {/* At the top of the sidebar, as White Noise's Mac has it (SidebarProfileSwitcherView.swift; #529). */}
          {!phone && section === "chats" && <ChatListProfile collapsed={collapsed} />}
          <header className="list-header">
            {phone && section === "settings" && <BackButton data-testid="back" onClick={navigation.back} />}
            {/* The picture is one tap from the other profiles, and the settings are under them (#529). */}
            {phone && section !== "settings" && <ChatListProfile phone />}
            <h1>{t(`${section}.title`)}</h1>
            {ListActions && !collapsed && <ListActions />}
          </header>
          <div key={section} className="list-body">
            <List collapsed={collapsed} />
          </div>
        </div>

        {!phone && showsList && <ListResizer width={width} allowsCollapse={collapsible} onResize={listWidth.set} />}

        {(!phone || item !== null) && (
          <div
            className="main"
            role="main"
            aria-label={t("nav.content")}
            hidden={!showsPane}
            tabIndex={-1}
            data-screen="pane"
            data-testid="main"
          >
            {/* Another chat or page starts without the failure of the last one, and the list stays. */}
            <ErrorBoundary key={`${section}/${item}`} fallback={(retry) => <PaneFailure retry={retry} />}>
              {item !== null && Pane ? <Pane id={item} /> : EmptyPane && <EmptyPane />}
            </ErrorBoundary>
          </div>
        )}

        {showsDetails && (
          <div
            className="details"
            role={layout.detailsBeside ? "complementary" : "main"}
            aria-label={t("nav.details")}
            tabIndex={-1}
            data-screen="details"
            data-testid="details"
            data-beside={layout.detailsBeside || undefined}
          >
            <ErrorBoundary key={`${section}/${item}`} fallback={(retry) => <DetailsFailure retry={retry} />}>
              <Details id={item} />
            </ErrorBoundary>
          </div>
        )}

        {phone && item === null && section !== "settings" && (
          <nav className="tabs" aria-label={t("nav.main")} data-testid="tabs">
            {sectionButton("chats", "tab")}
            {sectionButton("calls", "tab")}
          </nav>
        )}
      </div>
      {/* Outside the shell: it has the colours of what comes. */}
      {veil && (
        <div key={veil.key} className="radio-sweep" aria-hidden="true" data-to={veil.to} data-testid="radio-sweep">
          <div className="radio-sweep-sheet">{veil.to === "night" && <RadioLights />}</div>
        </div>
      )}
    </LayoutContext>
  );
}

/** A pane that threw while rendering. Back on a phone, as every pane has it. */
function PaneFailure({ retry }: { retry: () => void }) {
  const t = useT();
  const { columns } = useLayout();
  return (
    <>
      {/* Beside the list there is nothing to go back to, and an empty header is a line across the pane. */}
      {columns === 1 && <PaneHeader>{null}</PaneHeader>}
      <ErrorState
        title={t("ui.render-failed")}
        message={t("ui.render-failed-hint")}
        onRetry={retry}
        data-testid="pane-failed"
      />
    </>
  );
}

/** Details that threw while rendering: they can still be closed. */
function DetailsFailure({ retry }: { retry: () => void }) {
  const t = useT();
  return (
    <>
      <DetailsHeader title={t("nav.details")} />
      <ErrorState
        title={t("ui.render-failed")}
        message={t("ui.render-failed-hint")}
        onRetry={retry}
        data-testid="details-failed"
      />
    </>
  );
}

/** The active profile's picture, and what waits in the other profiles while their list is closed. */
function useOwnPicture() {
  const t = useT();
  const backend = useBackend();
  const account = useActiveAccount();
  const scopeId = useActiveScopeId();
  const src = account && scopeId !== null ? profilePictureSrc(backend, scopeId, account.pictureUrl ?? null) : null;
  const elsewhere = backgroundUnread(useAttention(), account?.accountIdHex ?? null);
  const unread =
    elsewhere > 0 ? t("nav.other-profiles-unread", { count: elsewhere, shown: unreadLabel(elsewhere) }) : null;
  const picture = (size: number) =>
    account ? (
      <Avatar name={account.displayName} publicKey={account.accountIdHex} size={size} src={src} />
    ) : (
      <Avatar name="" icon="user" tone="green" size={size} />
    );
  return { account, elsewhere, unread, picture };
}

/** The count of the other profiles on the picture's corner. */
function ElsewhereBadge({ count, testId }: { count: number; testId: string }) {
  return (
    <span className="avatar-button-unread" aria-hidden="true" data-testid={`${testId}-unread`}>
      {unreadLabel(count)}
    </span>
  );
}

/** The rail's avatar leads to the settings, which start with the profile (White Noise's MainView.swift; d-chats). */
function OwnAvatar({ label, testId, current = false }: { label: string; testId: string; current?: boolean }) {
  const { navigation } = useApp();
  const { elsewhere, unread, picture } = useOwnPicture();
  return (
    <button
      type="button"
      className="avatar-button"
      aria-label={unread === null ? label : `${label}. ${unread}`}
      aria-current={current ? "page" : undefined}
      data-testid={testId}
      onClick={() => navigation.showSection("settings")}
    >
      {picture(36)}
      {unread !== null && <ElsewhereBadge count={elsewhere} testId={testId} />}
    </button>
  );
}

/**
 * The own picture on the chat list: the header's on a phone (m-chats), the sidebar's top on a computer, with the name as
 * White Noise's Mac draws it (SidebarProfileSwitcherView.swift). It opens the profiles, one tap away, and under them the
 * settings, which a phone has no other way to (#529).
 */
function ChatListProfile({ phone = false, collapsed = false }: { phone?: boolean; collapsed?: boolean }) {
  const t = useT();
  const { navigation } = useApp();
  const { account, elsewhere, unread, picture } = useOwnPicture();
  const [switching, setSwitching] = useState(false);
  const label = t("nav.profiles-and-settings", { name: account?.displayName ?? "" });
  const named = !phone && !collapsed;
  return (
    <>
      <button
        type="button"
        className={named ? "list-profile" : "avatar-button"}
        aria-label={unread === null ? label : `${label}. ${unread}`}
        aria-haspopup="dialog"
        data-testid="chat-list-profile"
        onClick={() => setSwitching(true)}
      >
        {named ? (
          <>
            {picture(32)}
            <span className="list-profile-name">{account?.displayName}</span>
            {unread !== null && <UnreadBadge count={elsewhere} />}
            <Icon name="chevron-down" size={16} />
          </>
        ) : (
          <>
            {picture(phone ? 44 : 32)}
            {unread !== null && <ElsewhereBadge count={elsewhere} testId="chat-list-profile" />}
          </>
        )}
      </button>
      {switching && (
        <ProfileSwitcher onClose={() => setSwitching(false)} onSettings={() => navigation.showSection("settings")} />
      )}
    </>
  );
}
