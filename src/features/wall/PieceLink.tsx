// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The way from a piece to where it is played, read or seen.
import { openExternal } from "../../backend/external";
import type { WallKind } from "../../backend/wall";
import { useT } from "../../i18n";
import type { MessageKey } from "../../i18n/translate";
import { Button } from "../../ui";
import { linkIn, siteOf } from "./links";

const words: Readonly<Record<WallKind, { on: MessageKey; own: MessageKey }>> = {
  music: { on: "wall.listen-on", own: "wall.listen" },
  game: { on: "wall.play-on", own: "wall.play" },
  art: { on: "wall.see-on", own: "wall.see" },
  film: { on: "wall.watch-on", own: "wall.watch" },
  book: { on: "wall.read-on", own: "wall.read" },
  board: { on: "wall.play-on", own: "wall.play" },
};

export function PieceLink({ kind, url }: { kind: WallKind; url: string | null }) {
  const t = useT();
  const link = linkIn(url ?? "");
  if (!link) return null;
  const site = siteOf(link);
  const label = site ? t(site.about ? "wall.look-up-on" : words[kind].on, { site: site.name }) : t(words[kind].own, { site: link.hostname });
  return (
    <Button data-testid="wall-go" onClick={() => void openExternal(link.href)}>
      {label}
    </Button>
  );
}
