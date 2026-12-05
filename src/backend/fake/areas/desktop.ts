// SPDX-License-Identifier: AGPL-3.0-only
// A Mac, as far as the page can tell (or the Windows or Linux computer the fake is made as): the computer's choices, launch at login, notifications and saving. On a phone the
// commands answer `unsupported`, as the Rust side does.
import type { DesktopError, DesktopPreferences, LaunchAtLoginState, NotificationRoute } from "../../backend";
import type { FakeArea, FakeContext } from "../context";

const unsupported = { status: "error" as const, error: { code: "unsupported" } as DesktopError };
const ok = <Data>(data: Data) => ({ status: "ok" as const, data });
const downloads = "/Users/you/Downloads";

export const desktop = (({ phone, computer: system }: FakeContext) => {
  const computer = phone === null;
  let preferences: DesktopPreferences = {
    closeToTray: false,
    startInTray: false,
    saveFolder: downloads,
    saveFolderChosen: false,
    alwaysAskWhereToSave: false,
  };
  let launchAtLogin: LaunchAtLoginState = { enabled: false, failed: false };
  // A click is a test's: it answers `takeOpenedNotification` with an override.
  const opened: NotificationRoute | null = null;
  const change = (changes: Partial<DesktopPreferences>) => {
    if (!computer) return unsupported;
    preferences = { ...preferences, ...changes };
    return ok(preferences);
  };
  return {
    desktopSystem: async () => (computer ? system : null),
    setDesktopNotificationFocus: async () => {},
    showDesktopNotification: async () => (computer ? ok(null) : unsupported),
    takeOpenedNotification: async () => opened,
    setDesktopLabels: async () => {},
    setMenuState: async () => {},
    desktopPreferences: async () => (computer ? ok(preferences) : unsupported),
    setCloseToTray: async (enabled: boolean) => change({ closeToTray: enabled }),
    setStartInTray: async (enabled: boolean) => change({ startInTray: enabled }),
    setAlwaysAskWhereToSave: async (enabled: boolean) => change({ alwaysAskWhereToSave: enabled }),
    chooseSaveFolder: async () => change({ saveFolder: "/Users/you/Documents/Chats", saveFolderChosen: true }),
    saveAttachment: async (_url: string, fileName: string) =>
      computer ? ok({ type: "saved" as const, fileName: fileName.trim() || "attachment" }) : unsupported,
    launchAtLogin: async () => (computer ? ok(launchAtLogin) : unsupported),
    setLaunchAtLogin: async (enabled: boolean) => {
      if (!computer) return unsupported;
      launchAtLogin = { enabled, failed: false };
      return ok(launchAtLogin);
    },
  };
}) satisfies FakeArea;
