// SPDX-License-Identifier: AGPL-3.0-only
// The addresses of pictures.
import type { AvatarAsset, Backend } from "./backend";

/** The address of a picture MDK keeps, or none while it has none. A newer picture has another address. */
export function avatarSrc(backend: Backend, scopeId: string, asset: AvatarAsset | null): string | null {
  if (!asset?.reference || (asset.availability !== "ready" && asset.availability !== "stale")) return null;
  return backend.avatarUrl(`${scopeId}/asset/${asset.contentRevision}/${asset.reference}`);
}

/** The address of a picture a profile names. The web view itself fetches from nobody. */
export function profilePictureSrc(backend: Backend, scopeId: string, pictureUrl: string | null): string | null {
  return pictureUrl === null ? null : backend.avatarUrl(`${scopeId}/picture/${pictureUrl}`);
}

/** The same before any account is open: the inviter's picture on the welcome of an invite link (UI spec P0, card 9). */
export function welcomePictureSrc(backend: Backend, pictureUrl: string | null): string | null {
  return pictureUrl === null ? null : backend.avatarUrl(`welcome/picture/${pictureUrl}`);
}
