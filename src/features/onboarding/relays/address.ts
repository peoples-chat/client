// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupModel.swift (AccountSetupInput) and
// whitenoise-ios/Shared/AppContainerConfig.swift (RelayURL)
// Which addresses may be published as a relay's, or searched.
import { isNonPublicHost, isNonPublicRelayHost } from "../sanitize";
import { plainLine } from "../setup/presentation";

/** MDK caps a selection at this many addresses. */
export const maxRelays = 16;
const maxRelayBytes = 2048;

/** The address as it is compared and proposed. `null` for one that is not a public relay's. */
export function normalizedRelay(address: string): string | null {
  if (new TextEncoder().encode(address).length > maxRelayBytes) return null;
  if (/[\p{Cc}\p{Cf}\s]/u.test(address) || !URL.canParse(address)) return null;
  // As it is written: an URL respells an unusual spelling of an IPv4 address, and adds a path.
  const parts = /^wss:\/\/([^/?#\\]+)([^#]*)/i.exec(address);
  const authority = parts?.[1];
  const host = authority?.replace(/:\d*$/, "");
  if (!authority || !host || (!host.startsWith("[") && isNonPublicHost(host))) return null;
  const url = new URL(address);
  if (url.username || url.password || isNonPublicRelayHost(url.hostname)) return null;
  const port = authority.slice(host.length);
  const path = /^[/\\]/.test(parts[2] ?? "") ? url.pathname : "";
  return `wss://${url.hostname}${port}${path}${url.search}`;
}

/** Without what is the same address again. `null` when there are too many, or one of them is no relay's. */
export function normalizedRelays(addresses: string[]): string[] | null {
  if (addresses.length > maxRelays) return null;
  const all = addresses.map(normalizedRelay);
  return all.every((address) => address !== null) ? [...new Set(all)] : null;
}

/** What was typed, with space around it. Not two addresses. */
export const enteredRelay = (text: string): string | null => normalizedRelay(text.trim());

/** As text. Addresses come from relays, and nobody checked them. */
export const shownAddress = (address: string): string | null => plainLine(address, 512);

export function relayName(address: string): string | null {
  const normalized = normalizedRelay(address);
  return normalized && new URL(normalized).hostname;
}
