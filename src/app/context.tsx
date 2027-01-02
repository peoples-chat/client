// SPDX-License-Identifier: AGPL-3.0-only
// The session and the navigation in components. `presentChat` is translated from White Noise:
// whitenoise-ios/whitenoise-ios/Core/AppState+Routing.swift
import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useBackend } from "../backend/context";
import { createScopeOwner, type ScopeOwner } from "../features/chats/scope";
import { useBackendEvent } from "../backend/hooks";
import { useOptionalSignIn } from "../features/onboarding/context";
import { forgetAccount } from "../features/settings/account/forget";
import { type ChatRequest, createNavigation, type Navigation, type NavigationState } from "./navigation";
import { type Account, createSession, type Session, type SessionState } from "./session";

export interface AppContextValue {
  session: Session;
  navigation: Navigation;
  /**
   * Opens a chat, such as one just created or one a notification is about, in its account. Nothing happens for an account
   * that is not on this device or is signed out.
   */
  presentChat(request: ChatRequest): void;
  /** The active account's scope, for every screen. */
  scope: ScopeOwner;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ prepare, children }: { prepare?: () => Promise<void>; children: ReactNode }) {
  const backend = useBackend();
  const [value] = useState((): AppContextValue => {
    const navigation = createNavigation();
    const session = createSession({ backend, prepare, onActiveAccount: navigation.accountChanged });
    return {
      session,
      navigation,
      scope: createScopeOwner(backend, session),
      presentChat(request) {
        const accountRef = request.accountRef?.trim();
        if (accountRef && !session.canActivate(accountRef)) return;
        const activate = navigation.presentChat({ ...request, accountRef });
        if (activate !== null) session.setActiveAccount(activate).catch(() => {});
      },
    };
  });
  useEffect(() => value.session.start(), [value]);
  // The sign-in shows the setup the session's view names.
  const signIn = useOptionalSignIn();
  useEffect(() => signIn?.follow(value.session), [signIn, value]);
  useBackendEvent("appFocusChanged", ({ focused }) => value.navigation.setAppActive(focused));
  useBackendEvent("accountRemoved", (removed) => forgetAccount(removed));
  return <AppContext value={value}>{children}</AppContext>;
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp needs an AppProvider above it");
  return value;
}

export function useSession(): SessionState {
  const { session } = useApp();
  return useSyncExternalStore(session.subscribe, session.state);
}

export function useNavigation(): NavigationState {
  const { navigation } = useApp();
  return useSyncExternalStore(navigation.subscribe, navigation.state);
}

/**
 * While `chosen`, the list on screen shows a view the user chose, such as the filter Groups, and on a phone the system's
 * back calls `reset` before it leaves the list. It lies under the screens opened from the list, so back closes those first.
 */
export function useListView(chosen: boolean, reset: () => void) {
  const navigation = useContext(AppContext)?.navigation;
  const latest = useRef(reset);
  useLayoutEffect(() => {
    latest.current = reset;
  });
  useLayoutEffect(() => {
    if (!chosen || !navigation) return;
    navigation.setResetList(() => latest.current());
    return () => navigation.setResetList(null);
  }, [chosen, navigation]);
}

const noScope = () => () => {};

/**
 * The id of the active account's scope, which pictures are asked for in. Null while no account is active, and for a
 * component shown on its own.
 */
export function useActiveScopeId(): string | null {
  const scope = useContext(AppContext)?.scope;
  const state = useSyncExternalStore(scope?.subscribe ?? noScope, () => scope?.state());
  return state?.status === "ready" ? (state.data?.scopeId ?? null) : null;
}

const nobody = () => null;

/** The account that is signed in and shown. Null without one, and for a component shown on its own. */
export function useActiveAccount(): Account | null {
  const session = useContext(AppContext)?.session;
  const state = useSyncExternalStore(session?.subscribe ?? noScope, session?.state ?? nobody);
  return state?.accounts.find(({ accountRef }) => accountRef === state.activeAccountRef) ?? null;
}
