// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift and
// whitenoise-ios/whitenoise-ios/MainView.swift
// The frame every screen sits in: a stack with a tab bar on a phone; rail, list, pane and details on a desktop.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApp, useNavigation, useSession } from "../app/context";
import { depthOf, levelOf, type Section } from "../app/navigation";
import type { Screens } from "../app/screens";
import { useT } from "../i18n";
import { Avatar, BackButton, Icon, type IconName } from "../ui";
import { createChatListWidth, drawnWidth, isCollapsed } from "./chatListWidth";
import { ListResizer } from "./ListResizer";
import { LayoutContext, layoutFor, useWindowWidth } from "./layout";
import "./Shell.css";
import { useHistoryDepth } from "./useHistoryDepth";
import { useScreenFocus } from "./useScreenFocus";

const sectionIcons: Record<Section, IconName> = { chats: "message", calls: "phone", settings: "sliders" };

export function Shell({ screens }: { screens: Screens }) {
  const t = useT();
  const { navigation } = useApp();
  const state = useNavigation();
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
  useHistoryDepth(depth, navigation.back);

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
          <Icon name={sectionIcons[target]} size={24} />
        </span>
        {place === "tab" && <span>{label}</span>}
      </button>
    );
  };

  return (
    <LayoutContext value={layout}>
      <div ref={shell} className="shell" data-testid="shell" data-section={section} data-columns={layout.columns}>
        {!phone && (
          <nav className="rail" aria-label={t("nav.sections")} data-testid="rail">
            {sectionButton("chats", "rail")}
            {sectionButton("calls", "rail")}
            <span className="rail-spacer" />
            {sectionButton("settings", "rail")}
            <OwnAvatar label={t("nav.profile")} testId="rail-profile" />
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
          <header className="list-header">
            {phone && section === "settings" && <BackButton data-testid="back" onClick={navigation.back} />}
            {phone && section !== "settings" && (
              <OwnAvatar label={t("nav.settings-and-profile")} testId="open-settings" />
            )}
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
            {item !== null && Pane ? <Pane key={`${section}/${item}`} id={item} /> : EmptyPane && <EmptyPane />}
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
            <Details key={`${section}/${item}`} id={item} />
          </div>
        )}

        {phone && item === null && section !== "settings" && (
          <nav className="tabs" aria-label={t("nav.main")} data-testid="tabs">
            {sectionButton("chats", "tab")}
            {sectionButton("calls", "tab")}
          </nav>
        )}
      </div>
    </LayoutContext>
  );
}

/** The own avatar leads to the settings, which start with the profile. */
function OwnAvatar({ label, testId }: { label: string; testId: string }) {
  const { navigation } = useApp();
  const { accounts, activeAccountRef } = useSession();
  const account = accounts?.find(({ accountRef }) => accountRef === activeAccountRef);
  return (
    <button
      type="button"
      className="avatar-button"
      aria-label={label}
      data-testid={testId}
      onClick={() => navigation.showSection("settings")}
    >
      {account ? (
        <Avatar name={account.displayName} publicKey={account.accountIdHex} size={36} />
      ) : (
        <Avatar name="" icon="user" tone="green" size={36} />
      )}
    </button>
  );
}
