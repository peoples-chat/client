// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNAvatarPreview.swift, NativeAvatarBubble.swift and
// WNIdentityPalette.swift
import { type ReactNode, useState } from "react";
import { classes } from "./classes";
import { Icon, type IconName } from "./Icon";

/**
 * The tones for people; `self` is one's own tile in a call, `dashed` an invitation not taken up yet, `radio` a radio. The
 * design's third tone for people was honey; it is blue, as honey means radio (UI spec U15).
 */
export type AvatarTone = "green" | "neutral" | "blue" | "radio" | "self" | "dashed";

const peopleTones = ["green", "neutral", "blue"] as const;

/** Which of `count` colours a public key has: FNV-1a over its UTF-8 bytes, the same on every device. */
export function paletteIndex(publicKey: string, count: number): number {
  let hash = 14_695_981_039_346_656_037n;
  for (const byte of new TextEncoder().encode(publicKey)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1_099_511_628_211n);
  }
  return Number(hash % BigInt(count));
}

export function personTone(publicKey: string): AvatarTone {
  return peopleTones[paletteIndex(publicKey, peopleTones.length)] ?? "green";
}

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const firstLetters = (word: string, count: number) =>
  [...letters.segment(word)].slice(0, count).map((letter) => letter.segment).join("");

/** Two letters, as the design draws them: of the first and last name, or of the only one. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = words[0] ?? "";
  const last = words.at(-1) ?? "";
  const text = words.length > 1 ? firstLetters(first, 1) + firstLetters(last, 1) : firstLetters(first, 2);
  return text.toUpperCase() || "?";
}

/** The design's text size in an avatar: 10 in 28, 16 in 48, 44 in 128. */
export const initialsSize = (diameter: number) => Math.round(diameter * 0.34);

/**
 * Two overlapping circles in the box of one: a group (board 7.4.8 A, "Overlap means group"; Brian, 11 December 2026).
 * `front` is drawn at the bottom left over `back` at the top right, each `inner` wide; both are given that size by the
 * caller. With `ring`, the front one has a ring in the colour behind it (`--avatar-ring`), so that two faces separate.
 */
export function AvatarPair({
  size,
  inner,
  back,
  front,
  ring = false,
  testId,
}: {
  size: number;
  inner: number;
  back: ReactNode;
  front: ReactNode;
  ring?: boolean;
  testId?: string;
}) {
  return (
    <span
      className={classes("ui-avatar-pair", ring && "ui-avatar-pair-ring")}
      style={{ width: size, height: size, ["--avatar-ring-width" as string]: `${Math.max(1.5, size / 26)}px` }}
      aria-hidden
      data-testid={testId}
    >
      <span className="ui-avatar-pair-back" style={{ width: inner, height: inner }}>
        {back}
      </span>
      <span className="ui-avatar-pair-front" style={{ width: inner, height: inner }}>
        {front}
      </span>
    </span>
  );
}

/** A plain circle, the board's tint: behind a group's own picture. */
export function AvatarBack({ size }: { size: number }) {
  return <span className="ui-avatar ui-avatar-back" style={{ width: size, height: size }} />;
}

export function Avatar({
  name,
  publicKey,
  tone,
  size = 44,
  src,
  icon,
  label,
}: {
  name: string;
  /** Picks the tone; a rename does not change it. */
  publicKey?: string;
  tone?: AvatarTone;
  size?: number;
  /** Where the picture is served from by the back end, never a remote address. */
  src?: string | null;
  /** In place of initials: a group, note to self, a channel. */
  icon?: IconName;
  /** Beside the name an avatar says nothing new, so it is hidden unless this is set. */
  label?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const shown = tone ?? (icon ? "neutral" : personTone(publicKey ?? name));
  return (
    <span
      className={classes("ui-avatar", `ui-avatar-${shown}`)}
      style={{ width: size, height: size, fontSize: initialsSize(size) }}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {icon ? <Icon name={icon} size={Math.max(12, Math.round(size * 0.46))} stroke={2} /> : initials(name)}
      {/* Over the initials, so that a slow or broken picture leaves them and not an empty circle. */}
      {src && src !== failed && (
        <img src={src} alt="" draggable={false} data-testid="avatar-picture" onError={() => setFailed(src)} />
      )}
    </span>
  );
}
