// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/ContactAvatarPayload.swift (a row that only has a
// person's id draws the picture the conversation or their direct chat already shows) and
// Core/WorkspaceState+ChatList.swift (messageSenderProfiles: one's own picture is the active account's)
import { useActiveAccount, useActiveScopeId } from "../../app/context";
import { usePersonAvatarSrc } from "../../backend/avatars";
import { useOptionalBackend } from "../../backend/context";
import { profilePictureSrc } from "../../backend/people";
import { Avatar } from "../../ui";

/** A person in a list: their picture when one is known, else their initials. */
export function PersonAvatar({
  accountIdHex,
  name,
  size,
  pictureUrl = null,
}: {
  accountIdHex: string;
  name: string;
  size?: number;
  /** The address their profile names, as this device has it, for when no row on screen shows their picture. */
  pictureUrl?: string | null;
}) {
  const backend = useOptionalBackend();
  const scopeId = useActiveScopeId();
  const own = useActiveAccount();
  const seen = usePersonAvatarSrc(scopeId, accountIdHex);
  const isOwn = own?.accountIdHex.toLowerCase() === accountIdHex.toLowerCase();
  const address = isOwn ? (own.pictureUrl ?? null) : pictureUrl;
  const src = seen ?? (backend && scopeId !== null ? profilePictureSrc(backend, scopeId, address) : null);
  return <Avatar name={name} publicKey={accountIdHex} size={size} src={src} />;
}
