// SPDX-License-Identifier: AGPL-3.0-only
// The picture's fallback and its hiding from screen readers are translated from White Noise:
// whitenoise-ios/Components/WNAvatarPreview.swift and NativeAvatarBubble.swift
import { useState } from "react";
import { classes } from "./classes";
import { Icon, type IconName } from "./Icon";
import { type Stamp, stampOf } from "./stamp";

/** `self` is one's own tile in a call, `dashed` an invitation not taken up yet, `radio` a radio. People have an ink of their own. */
export type AvatarTone = "green" | "neutral" | "radio" | "self" | "dashed";

/**
 * A person is a round seal and a group a square postage stamp, so that neither is taken for the other, with a picture or
 * without one. Without one it has a print of its own: a pattern in an ink, always the same for a key.
 */
export function Avatar({
  name,
  publicKey,
  group = false,
  tone,
  size = 46,
  src,
  icon,
  label,
  stamp: chosen,
}: {
  name: string;
  /** Picks the print, a group's id as a person's key; a rename does not change it. */
  publicKey?: string;
  group?: boolean;
  tone?: AvatarTone;
  size?: number;
  /** Where the picture is served from by the back end, never a remote address. */
  src?: string | null;
  /** In place of the print: note to self, a channel, a device. */
  icon?: IconName;
  /** Beside the name an avatar says nothing new, so it is hidden unless this is set. */
  label?: string;
  /** In place of the key's own print. */
  stamp?: Stamp;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const stamp = chosen ?? stampOf(publicKey ?? name);
  const shown = (chosen ? undefined : tone) ?? (icon ? "neutral" : stamp.ink);
  return (
    <span
      className={classes("ui-avatar", group && "ui-avatar-group", `ui-avatar-${shown}`)}
      style={{ width: size, height: size }}
      data-print={icon ? undefined : `${stamp.pattern} ${stamp.ink}`}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {icon ? (
        <Icon name={icon} size={Math.max(12, Math.round(size * 0.5))} />
      ) : (
        <span className={classes("ui-avatar-print", `ui-avatar-print-${stamp.pattern}`)} />
      )}
      {/* Over the print, so that a slow or broken picture leaves it and not an empty shape. */}
      {src && src !== failed && (
        <img src={src} alt="" draggable={false} data-testid="avatar-picture" onError={() => setFailed(src)} />
      )}
    </span>
  );
}
