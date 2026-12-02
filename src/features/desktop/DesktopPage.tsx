// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/settings_pages.odin (Startup: launch at login, start minimized to
// tray, close to tray), whitenoise-mac/whitenoise-mac/Core/LaunchAtLogin.swift (the switch and its failure) and
// Core/Media/MediaDownloadDestination.swift (the download folder, asking every time). Layout: m-settings, d-settings.
// The computer's own settings. On a phone the page says it has none.
import { useEffect, useState } from "react";
import type { DesktopPreferences, LaunchAtLoginState } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { ListRow, SectionHeading, SwitchRow, toasts } from "../../ui";
import { useDesktopSystem } from "./DesktopIntegration";

type Answer<Data> = Promise<{ status: "ok"; data: Data } | { status: "error"; error: unknown }>;

export function DesktopPage() {
  const t = useT();
  const backend = useBackend();
  const system = useDesktopSystem();
  const [preferences, setPreferences] = useState<DesktopPreferences | null>(null);
  const [login, setLogin] = useState<LaunchAtLoginState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!system) return;
    let current = true;
    void backend.commands.desktopPreferences().then((answer) => {
      if (current && answer.status === "ok") setPreferences(answer.data);
    });
    void backend.commands.launchAtLogin().then((answer) => {
      if (current && answer.status === "ok") setLogin(answer.data);
    });
    return () => {
      current = false;
    };
  }, [backend, system]);

  if (system === undefined) return null;
  if (system === null) return <p className="settings-hint">{t("desktop.unavailable")}</p>;

  const change = async (answer: Answer<DesktopPreferences>) => {
    setBusy(true);
    try {
      const result = await answer;
      if (result.status === "ok") setPreferences(result.data);
      else toasts.error({ title: t("desktop.preferences-failed") });
    } catch {
      toasts.error({ title: t("desktop.preferences-failed") });
    } finally {
      setBusy(false);
    }
  };

  const changeLogin = async (enabled: boolean) => {
    setBusy(true);
    try {
      const result = await backend.commands.setLaunchAtLogin(enabled);
      if (result.status === "ok") {
        setLogin(result.data);
        if (result.data.failed) toasts.error({ title: t("desktop.launch-at-login-failed") });
      } else toasts.error({ title: t("desktop.launch-at-login-failed") });
    } catch {
      toasts.error({ title: t("desktop.launch-at-login-failed") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="desktop-settings" data-testid="desktop-settings">
      <SectionHeading>{t("desktop.startup")}</SectionHeading>
      <SwitchRow
        icon="computer"
        label={t("desktop.launch-at-login")}
        checked={login?.enabled ?? false}
        disabled={busy || login === null}
        onChange={(enabled) => void changeLogin(enabled)}
        data-testid="launch-at-login"
      />
      <SwitchRow
        icon="arrow-down-left"
        label={t("desktop.close-to-tray")}
        subtitle={t("desktop.close-to-tray-hint")}
        checked={preferences?.closeToTray ?? false}
        disabled={busy || preferences === null}
        onChange={(enabled) => void change(backend.commands.setCloseToTray(enabled))}
        data-testid="close-to-tray"
      />
      <SwitchRow
        icon="eye"
        label={t("desktop.start-in-tray")}
        subtitle={t("desktop.start-in-tray-hint")}
        checked={preferences?.startInTray ?? false}
        disabled={busy || preferences === null}
        onChange={(enabled) => void change(backend.commands.setStartInTray(enabled))}
        data-testid="start-in-tray"
      />

      <SectionHeading>{t("desktop.downloads")}</SectionHeading>
      <ListRow
        icon="download"
        label={t("desktop.save-folder")}
        value={preferences?.saveFolder ?? t("desktop.save-folder-none")}
        chevron
        disabled={busy || preferences === null}
        onClick={() => void change(backend.commands.chooseSaveFolder(t("desktop.save-folder-change")))}
        data-testid="save-folder"
      />
      <SwitchRow
        icon="help"
        label={t("desktop.always-ask")}
        checked={preferences?.alwaysAskWhereToSave ?? false}
        disabled={busy || preferences === null}
        onChange={(enabled) => void change(backend.commands.setAlwaysAskWhereToSave(enabled))}
        data-testid="always-ask"
      />
    </div>
  );
}
