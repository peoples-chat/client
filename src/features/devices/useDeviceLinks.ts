// SPDX-License-Identifier: AGPL-3.0-only
// The app's one store of linked devices, in components.
import { useEffect, useSyncExternalStore } from "react";
import { useSession } from "../../app/context";
import type { Backend } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { createDeviceLinks, type DeviceLinks, type DeviceLinksState } from "./store";

const stores = new WeakMap<Backend, DeviceLinks>();

/** The store of this back end, made at the first ask. */
export function deviceLinksOf(backend: Backend): DeviceLinks {
  let links = stores.get(backend);
  if (!links) {
    links = createDeviceLinks(backend);
    stores.set(backend, links);
  }
  return links;
}

export function useDeviceLinks(): { links: DeviceLinks; state: DeviceLinksState } {
  const links = deviceLinksOf(useBackend());
  const state = useSyncExternalStore(links.subscribe, links.state);
  return { links, state };
}

/** The account that is open, while it is signed in. */
export function useActiveAccountIdHex(): string | null {
  const { accounts, activeAccountRef } = useSession();
  return accounts.find(({ accountRef, signedOut }) => accountRef === activeAccountRef && !signedOut)?.accountIdHex ?? null;
}

/** For a screen that shows the active account's devices: the overlay opens its scope for them. */
export function useWantDeviceLinks(): { links: DeviceLinks; state: DeviceLinksState } {
  const own = useDeviceLinks();
  const active = useActiveAccountIdHex();
  const { links } = own;
  useEffect(() => {
    if (active !== null) links.want(active);
  }, [links, active]);
  return own;
}

/** The time a screen words "3 days ago" against. */
export const now = () => new Date();
