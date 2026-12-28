// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. One's own wall on one's profile: gluing something on, changing it, and the drawer with what came off,
// which nobody else sees.
import { useCallback, useEffect, useState } from "react";
import { mostUp, type OwnWall as Walls, type WallBackend, type WallPiece } from "../../backend/wall";
import { useLoad } from "../../backend/hooks";
import { useT } from "../../i18n";
import { Button, ListRow, SectionHeading, Sheet, toasts } from "../../ui";
import { GlueSheet } from "./GlueSheet";
import { PieceLink } from "./PieceLink";
import { Wall } from "./Wall";

type Open = { sheet: "glue"; piece: WallPiece | null } | { sheet: "drawer" | "full" };

export default function OwnWall({ wall, scopeId, accountIdHex }: { wall: WallBackend; scopeId: string; accountIdHex: string }) {
  const t = useT();
  const { state, reload } = useLoad(useCallback(() => wall.ownWall(scopeId), [wall, scopeId]));
  const [walls, setWalls] = useState<Walls | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [justGlued, setJustGlued] = useState<string | null>(null);
  useEffect(() => {
    if (state.status === "ready") setWalls(state.data);
  }, [state]);
  useEffect(() => wall.onWallChanged((id) => id === accountIdHex && reload()), [wall, accountIdHex, reload]);
  if (!walls) return null;

  const { up, drawer } = walls;
  const save = (next: Walls) => {
    setWalls(next);
    wall.saveOwnWall(scopeId, next).catch(() => {
      setWalls(walls);
      toasts.error({ title: t("wall.not-saved") });
    });
  };
  const without = (list: readonly WallPiece[], piece: WallPiece) => list.filter(({ id }) => id !== piece.id);
  const peel = (piece: WallPiece) => {
    save({ up: without(up, piece), drawer: [piece, ...drawer] });
    toasts.success({ title: t("wall.in-drawer") });
  };
  const glue = (piece: WallPiece, from = drawer) => {
    const changed = up.some(({ id }) => id === piece.id);
    save({ up: changed ? up.map((old) => (old.id === piece.id ? piece : old)) : [...up, piece], drawer: from });
    if (!changed) setJustGlued(piece.id);
    setOpen(null);
  };
  const isFull = up.length >= mostUp;
  return (
    <section className="wall-section" data-testid="own-wall">
      <SectionHeading>{t("wall.own")}</SectionHeading>
      <p className="wall-hint">{t(up.length > 0 ? "wall.seen-by" : "wall.empty")}</p>
      <Wall
        pieces={up}
        justGlued={justGlued}
        words={(piece, leave) => (
          <>
            {piece.why && <blockquote className="wall-why">{piece.why}</blockquote>}
            <PieceLink kind={piece.kind} url={piece.url} />
            <div className="wall-near-buttons">
              <Button emphasis="text" size="standard" icon="pencil" data-testid="wall-change" onClick={() => leave(() => setOpen({ sheet: "glue", piece }))}>
                {t("wall.change")}
              </Button>
              <Button emphasis="text" size="standard" icon="archive" data-testid="wall-peel" onClick={() => leave(() => peel(piece), true)}>
                {t("wall.peel")}
              </Button>
            </div>
          </>
        )}
      />
      <ListRow
        icon="plus"
        iconTone="accent"
        label={t("wall.glue")}
        value={up.length > 0 ? t("wall.count", { count: up.length, most: mostUp }) : undefined}
        data-testid="wall-add"
        onClick={() => setOpen(isFull ? { sheet: "full" } : { sheet: "glue", piece: null })}
      />
      {drawer.length > 0 && (
        <ListRow icon="archive" label={t("wall.drawer")} value={drawer.length} chevron data-testid="wall-drawer" onClick={() => setOpen({ sheet: "drawer" })} />
      )}
      {open?.sheet === "glue" && <GlueSheet wall={wall} piece={open.piece} onGlue={(piece) => glue(piece)} onClose={() => setOpen(null)} />}
      {open?.sheet === "full" && (
        <Sheet title={t("wall.full")} subtitle={t("wall.full-which")} onClose={() => setOpen(null)} data-testid="wall-full">
          {up.map((piece) => (
            <ListRow
              key={piece.id}
              icon="archive"
              label={piece.title}
              subtitle={piece.by}
              onClick={() => {
                peel(piece);
                setOpen({ sheet: "glue", piece: null });
              }}
            />
          ))}
        </Sheet>
      )}
      {open?.sheet === "drawer" && (
        <Sheet title={t("wall.drawer")} subtitle={t("wall.drawer-hint")} onClose={() => setOpen(null)} data-testid="wall-drawer-sheet">
          {drawer.map((piece) => (
            <div key={piece.id} className="wall-drawer-row">
              <ListRow label={piece.title} subtitle={piece.by} />
              <Button
                size="compact"
                emphasis="secondary"
                data-testid="wall-glue-back"
                onClick={() => (isFull ? setOpen({ sheet: "full" }) : glue(piece, without(drawer, piece)))}
              >
                {t("wall.glue-back")}
              </Button>
              <Button
                size="compact"
                emphasis="text"
                data-testid="wall-throw-away"
                onClick={() => {
                  save({ up, drawer: without(drawer, piece) });
                  if (drawer.length === 1) setOpen(null);
                }}
              >
                {t("wall.throw-away")}
              </Button>
            </div>
          ))}
        </Sheet>
      )}
    </section>
  );
}
