// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/LinkPreview/LinkPreviewPreference.swift and
// whitenoise-ios/whitenoise-ios/Conversation/LinkPreviewSettingsStore.swift
// "Show link previews", as the back end keeps it: one copy for the whole page, so the conversation follows the switch.
import { useEffect, useSyncExternalStore } from "react";
import type { Commands, LinkPreviewErrorCode } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";

export interface LinkPreviewSettingsState {
  /** `null` until the back end said. Nothing is fetched until it says on. */
  enabled: boolean | null;
  saving: boolean;
  /** Why the last change was not kept. */
  error: LinkPreviewErrorCode | null;
}

interface Store {
  state: LinkPreviewSettingsState;
  listeners: Set<() => void>;
  loading: Promise<void> | null;
}

const stores = new WeakMap<Commands, Store>();

function storeOf(commands: Commands): Store {
  let store = stores.get(commands);
  if (!store) {
    store = { state: { enabled: null, saving: false, error: null }, listeners: new Set(), loading: null };
    stores.set(commands, store);
  }
  return store;
}

function update(store: Store, change: Partial<LinkPreviewSettingsState>) {
  store.state = { ...store.state, ...change };
  for (const listener of store.listeners) listener();
}

function load(commands: Commands, store: Store) {
  store.loading ??= commands
    .linkPreviewSettings()
    .then(({ enabled }) => update(store, { enabled }))
    // A call the back end refused leaves previews off; the next screen asks again.
    .catch(() => update(store, { enabled: false }))
    .finally(() => {
      store.loading = null;
    });
}

export async function setLinkPreviewsEnabled(commands: Commands, enabled: boolean): Promise<void> {
  const store = storeOf(commands);
  update(store, { saving: true, error: null });
  try {
    const answer = await commands.setLinkPreviewsEnabled(enabled);
    update(store, answer.status === "ok" ? { enabled: answer.data.enabled } : { error: answer.error.code });
  } catch {
    update(store, { error: "unwritable" });
  } finally {
    update(store, { saving: false });
  }
}

/** The switch's state, read from the back end the first time something shows it. */
export function useLinkPreviewSettings(): LinkPreviewSettingsState {
  const { commands } = useBackend();
  const store = storeOf(commands);
  const state = useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    () => store.state,
  );
  useEffect(() => {
    if (store.state.enabled === null) load(commands, store);
  }, [commands, store]);
  return state;
}

/** The back end answered that previews are off (Erase App Data turns them off with the rest). */
export function previewsWereOff(commands: Commands) {
  const store = storeOf(commands);
  if (store.state.enabled !== false) update(store, { enabled: false });
}
