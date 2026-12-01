// SPDX-License-Identifier: AGPL-3.0-only
// The frame every screen sits in: one column with a tab bar on a phone; rail, list and main pane from 900 px.
import { type ReactNode, useState } from "react";
import { useBackend } from "../backend/context";
import { useLoad } from "../backend/hooks";
import { useT, userFacingError } from "../i18n";
import { Button } from "../ui";
import { BackIcon, CallsIcon, ChatsIcon, PersonIcon, SettingsIcon } from "./icons";
import "./Shell.css";

type Section = "chats" | "calls" | "settings";

export function Shell() {
  const t = useT();
  const [section, setSection] = useState<Section>("chats");

  const item = (target: Section, label: string, icon: ReactNode, place: "rail" | "tab") => (
    <button
      type="button"
      className={`${place}-item`}
      aria-label={label}
      aria-current={section === target ? "page" : undefined}
      data-testid={`${place}-${target}`}
      onClick={() => setSection(target)}
    >
      <span className={`${place}-icon`}>{icon}</span>
      {place === "tab" && <span>{label}</span>}
    </button>
  );

  return (
    <div className="shell" data-testid="shell" data-section={section}>
      <nav className="rail" aria-label={t("nav.sections")} data-testid="rail">
        {item("chats", t("chats.title"), <ChatsIcon />, "rail")}
        {item("calls", t("calls.title"), <CallsIcon />, "rail")}
        <span className="rail-spacer" />
        {item("settings", t("settings.title"), <SettingsIcon />, "rail")}
        <button
          type="button"
          className="avatar-button"
          aria-label={t("nav.profile")}
          data-testid="rail-profile"
          onClick={() => setSection("settings")}
        >
          <span className="avatar">
            <PersonIcon />
          </span>
        </button>
      </nav>

      <aside className="list" data-testid="list">
        <header className="list-header">
          {section === "settings" ? (
            <button
              type="button"
              className="phone-only icon-button"
              aria-label={t("nav.back")}
              data-testid="back"
              onClick={() => setSection("chats")}
            >
              <BackIcon />
            </button>
          ) : (
            <button
              type="button"
              className="phone-only avatar-button"
              aria-label={t("nav.settings-and-profile")}
              data-testid="open-settings"
              onClick={() => setSection("settings")}
            >
              <span className="avatar">
                <PersonIcon />
              </span>
            </button>
          )}
          <h1>{t(`${section}.title`)}</h1>
        </header>
        <div className="list-body">
          {section === "settings" ? <Version /> : <p className="empty">{t(`${section}.empty`)}</p>}
        </div>
      </aside>

      <main className="main" data-testid="main">
        {section !== "settings" && <p className="empty">{t(`${section}.none-selected`)}</p>}
      </main>

      {section !== "settings" && (
        <nav className="tabs" aria-label={t("nav.main")} data-testid="tabs">
          {item("chats", t("chats.title"), <ChatsIcon />, "tab")}
          {item("calls", t("calls.title"), <CallsIcon />, "tab")}
        </nav>
      )}
    </div>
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
  const info = state.data;
  return (
    <p className="version" data-testid="version">
      {t("settings.version", { version: info.version, mdkVersion: info.mdkVersion })}
    </p>
  );
}
