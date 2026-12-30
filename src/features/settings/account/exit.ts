// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppState.swift (activateAccount, signOut, completeSignOut,
// signOutAndWipeActiveAccount, eraseAppData: its accounts and files are the back end's), Settings/SignOutView.swift, Settings/AccountExitPresentation.swift and
// Settings/AppDataErasureState.swift
// Leaving an account, and choosing the next. It outlives the screen that started it: the account's screens go with it.
import { useSyncExternalStore } from "react";
import { type AppContextValue, useApp } from "../../../app/context";
import { deviceStorage, type SessionStorage } from "../../../app/session";
import { chatColourStore, textSizeStore } from "../../../app/theme/appearance";
import { themeStore } from "../../../app/theme/theme";
import type { AccountItem, Backend } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { rereadDeviceSettings } from "../../../backend/deviceSettings";
import { presentError, setLanguage, t, userFacingError } from "../../../i18n";
import { toasts } from "../../../ui";
import { appLockOf } from "../../lock/appLock";
import { nameOf } from "./rules";
import { isClean, signOutReport, type WipeFailure, type WipeReport, wipeReport } from "./wipeReport";

export const erasurePendingKey = "marmot.appDataErasurePending";

export type ExitIntent = "signOut" | "deleteProfile";

export interface ExitState {
  /** The account to leave, as it was when the user asked. */
  leaving: { intent: ExitIntent; account: AccountItem; name: string } | null;
  busy: boolean;
  error: string | null;
  report: WipeReport | null;
  /** The profile that is being switched to. */
  activating: string | null;
  adding: boolean;
  erase: { open: boolean; busy: boolean; failed: boolean };
}

const noErasure: ExitState["erase"] = { open: false, busy: false, failed: false };

export interface ExitOptions {
  backend: Backend;
  session: AppContextValue["session"];
  navigation: AppContextValue["navigation"];
  scope: Pick<AppContextValue["scope"], "restore">;
  storage?: SessionStorage;
  /** Removes what the app stored on this device, but for the keys in `keep`. */
  clearPreferences?: (keep: string[]) => void;
}

/** Its text is for the user. */
class ExitError extends Error {}

function clearLocalStorage(keep: string[]) {
  for (const key of Object.keys(localStorage)) if (!keep.includes(key)) localStorage.removeItem(key);
}

export function createAccountExit({
  backend,
  session,
  navigation,
  scope,
  storage = deviceStorage(),
  clearPreferences = clearLocalStorage,
}: ExitOptions) {
  const { commands } = backend;
  const pending = storage.getItem(erasurePendingKey) !== null;
  let state: ExitState = {
    leaving: null,
    busy: false,
    error: null,
    report: null,
    activating: null,
    adding: false,
    erase: { ...noErasure, open: pending, failed: pending },
  };
  /** After signing out, choosing the next profile leads back to the settings. */
  let returnsToSettings = false;
  const listeners = new Set<() => void>();

  function set(change: Partial<ExitState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  /** Nothing else may begin. An erasure that did not finish keeps the accounts that are left out of use. */
  const working = () => state.busy || state.erase.busy || state.erase.failed;

  /** The account is left. The user chooses the next one, even if there is only one: never another identity by surprise. */
  async function settle(): Promise<WipeFailure[]> {
    returnsToSettings = true;
    session.requestProfileSelection();
    try {
      await session.refreshAccounts();
      return [];
    } catch {
      return [{ subject: null, kind: "accountRefresh" }];
    }
  }

  /** Answers whether its cleanup finished. Throws unless the account is really signed out. */
  async function signOutOf({ label }: AccountItem): Promise<boolean> {
    const { outcome } = await unwrap(commands.signOut(label));
    if (!outcome || outcome.localCleanup.completed) return true;
    const { accounts } = await unwrap(commands.listAccounts());
    if (accounts.some((other) => other.label === label && !other.signedOut)) {
      throw new ExitError(t("accountSettings.cleanup-unfinished"));
    }
    return false;
  }

  async function signOut(account: AccountItem): Promise<WipeReport> {
    const failures: WipeFailure[] = (await signOutOf(account)) ? [] : [{ subject: null, kind: "cleanup" }];
    return signOutReport([...failures, ...(await settle())]);
  }

  /** What the app keeps of the account besides goes when the back end says it is gone (`forgetAccount`). */
  async function wipe(account: AccountItem): Promise<WipeReport> {
    const { removed, outcome } = await unwrap(commands.removeAccount(account.label));
    if (!removed) throw new ExitError(t("accountSettings.data-remains"));
    return wipeReport(outcome, await settle());
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    ask(intent: ExitIntent, account: AccountItem) {
      if (working() || account.label !== session.state().activeAccountRef) return;
      set({ leaving: { intent, account, name: nameOf(account) }, error: null });
    },
    cancel() {
      if (!state.busy) set({ leaving: null, error: null });
    },
    clearError: () => set({ error: null }),

    async leave(wiping: boolean) {
      const { leaving } = state;
      if (!leaving || working() || leaving.account.label !== session.state().activeAccountRef) return;
      set({ busy: true, error: null });
      try {
        const report = await (wiping ? wipe(leaving.account) : signOut(leaving.account));
        set({ busy: false, leaving: null, report: isClean(report) ? null : report });
      } catch (error) {
        const title = t(wiping ? "accountSettings.could-not-wipe" : "accountSettings.could-not-sign-out");
        const reason = error instanceof ExitError ? error.message : userFacingError(error);
        set({ busy: false, error: `${title}\n${reason}` });
      }
    },
    closeReport: () => set({ report: null }),
    /** A wipe begun elsewhere (the unlinked notice's Delete Everything): its report, when it has something to say. */
    showReport(report: WipeReport) {
      if (!isClean(report)) set({ report });
    },

    /** Answers whether the account is the active one now. */
    async activate(account: AccountItem): Promise<boolean> {
      if (account.label === session.state().activeAccountRef) return true;
      if (working() || state.activating !== null) return false;
      set({ activating: account.label });
      try {
        await unwrap(commands.activateAccountScope(account.label));
        const opensSettings = returnsToSettings;
        returnsToSettings = false;
        session.setActiveAccount(account.label);
        if (opensSettings) navigation.showSection("settings");
        return true;
      } catch (error) {
        toasts.error(presentError(t("accountSettings.could-not-switch"), error));
        return false;
      } finally {
        set({ activating: null });
      }
    },

    addProfile() {
      if (!working()) set({ adding: true });
    },
    /**
     * Its setup moves the back end to the new account while the screens show this one. However it ends, the account that is
     * shown, the new one when it was entered, has the back end's scope again.
     */
    closeAddProfile() {
      set({ adding: false });
      void scope.restore();
    },

    askErase() {
      if (!working()) set({ erase: { ...noErasure, open: true } });
    },
    cancelErase() {
      if (!working()) set({ erase: noErasure });
    },
    /** Until it is finished it is tried again, also after a restart. */
    async erase() {
      if (state.erase.busy || state.busy) return;
      storage.setItem(erasurePendingKey, "true");
      set({ erase: { ...noErasure, open: true, busy: true, failed: state.erase.failed } });
      try {
        // Every account is removed here only, then the storage folder is emptied: no relay is asked anything.
        await unwrap(commands.eraseAppData());
        themeStore.resetToDefaults();
        setLanguage("system");
        chatColourStore.reset();
        textSizeStore.reset();
        appLockOf(backend).reset();
        clearPreferences([erasurePendingKey]);
        await rereadDeviceSettings();
        returnsToSettings = false;
        await session.refreshAccounts();
        storage.removeItem(erasurePendingKey);
        set({
          erase: noErasure,
          leaving: null,
          error: null,
          report: null,
          adding: false,
        });
      } catch {
        set({ erase: { ...noErasure, open: true, failed: true } });
      }
    },
  };
}

export type AccountExit = ReturnType<typeof createAccountExit>;

const exits = new WeakMap<AppContextValue, AccountExit>();

/** The app's one. */
export function useAccountExit(): { exit: AccountExit; state: ExitState } {
  const app = useApp();
  const backend = useBackend();
  let exit = exits.get(app);
  if (!exit) {
    exit = createAccountExit({ backend, session: app.session, navigation: app.navigation, scope: app.scope });
    exits.set(app, exit);
  }
  return { exit, state: useSyncExternalStore(exit.subscribe, exit.state) };
}
