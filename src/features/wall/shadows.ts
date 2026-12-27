// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The things' shadows: close by, for one that hangs, and far off, for one held up to the eye.
import type { ThingName } from "./things";

const pictures = import.meta.glob<string>("../../styles/objects/wall/*-{shadow,far}*.webp", { eager: true, query: "?url", import: "default" });

export const shadowOf = (thing: ThingName, far: boolean, night: boolean): string =>
  pictures[`../../styles/objects/wall/${thing}-${far ? "far" : "shadow"}${night ? "-night" : ""}.webp`] ?? "";
