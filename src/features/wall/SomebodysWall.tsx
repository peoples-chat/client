// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Somebody else's wall on their profile, and whether they can see one's own.
import { useCallback, useEffect, useRef, useState } from "react";
import { mostUp, type WallBackend, type WallPiece } from "../../backend/wall";
import { useLoad } from "../../backend/hooks";
import { useT } from "../../i18n";
import { Button, SectionHeading, SwitchRow, toasts } from "../../ui";
import { PieceLink } from "./PieceLink";
import { Wall } from "./Wall";

/** Puts a copy of `piece` on one's own wall. `full`: there was no room. */
export async function glueToOwn(wall: WallBackend, scopeId: string, piece: WallPiece): Promise<"glued" | "full"> {
  const own = await wall.ownWall(scopeId);
  if (own.up.length >= mostUp) return "full";
  // Why somebody else loves it is theirs to say.
  await wall.saveOwnWall(scopeId, { ...own, up: [...own.up, { ...piece, id: crypto.randomUUID(), why: "" }] });
  return "glued";
}

export function GlueToOwn({ wall, scopeId, piece }: { wall: WallBackend; scopeId: string; piece: WallPiece }) {
  const t = useT();
  const [state, setState] = useState<"idle" | "busy" | "glued">("idle");
  const glue = async () => {
    setState("busy");
    try {
      const answer = await glueToOwn(wall, scopeId, piece);
      if (answer === "full") toasts.warning({ title: t("wall.full"), message: t("wall.full-elsewhere") });
      setState(answer === "full" ? "idle" : "glued");
    } catch {
      toasts.error({ title: t("wall.not-saved") });
      setState("idle");
    }
  };
  return (
    <Button
      emphasis="text"
      size="standard"
      icon={state === "glued" ? "tick" : "plus"}
      loading={state === "busy"}
      disabled={state === "glued"}
      data-testid="wall-glue-too"
      onClick={() => void glue()}
    >
      {t(state === "glued" ? "wall.on-yours" : "wall.glue-to-mine")}
    </Button>
  );
}

export default function SomebodysWall({
  wall,
  scopeId,
  accountIdHex,
  name,
}: {
  wall: WallBackend;
  scopeId: string;
  accountIdHex: string;
  name: string;
}) {
  const t = useT();
  const { state, reload } = useLoad(useCallback(() => wall.wallOf(scopeId, accountIdHex), [wall, scopeId, accountIdHex]));
  // What was there stays while it is read again.
  const last = useRef<readonly WallPiece[]>([]);
  if (state.status === "ready") last.current = state.data;
  useEffect(() => wall.onWallChanged((id) => id === accountIdHex && reload()), [wall, accountIdHex, reload]);
  const pieces = last.current;
  return (
    <section className="wall-section" data-testid="somebodys-wall">
      {pieces.length > 0 && (
        <>
          <SectionHeading>{t("wall.of", { name })}</SectionHeading>
          <Wall
            pieces={pieces}
            words={(piece) => (
              <>
                {piece.why && <blockquote className="wall-why">{piece.why}</blockquote>}
                <PieceLink kind={piece.kind} url={piece.url} />
                <GlueToOwn wall={wall} scopeId={scopeId} piece={piece} />
              </>
            )}
          />
        </>
      )}
      <SeesMine wall={wall} scopeId={scopeId} accountIdHex={accountIdHex} name={name} />
    </section>
  );
}

function SeesMine({ wall, scopeId, accountIdHex, name }: { wall: WallBackend; scopeId: string; accountIdHex: string; name: string }) {
  const t = useT();
  const { state } = useLoad(useCallback(() => wall.showsWallTo(scopeId, accountIdHex), [wall, scopeId, accountIdHex]));
  const [chosen, setChosen] = useState<boolean | null>(null);
  const change = (shows: boolean) => {
    setChosen(shows);
    wall.setShowsWallTo(scopeId, accountIdHex, shows).catch(() => {
      setChosen(!shows);
      toasts.error({ title: t("wall.not-saved") });
    });
  };
  if (state.status !== "ready") return null;
  return <SwitchRow icon="picture" label={t("wall.sees-mine", { name })} checked={chosen ?? state.data} onChange={change} data-testid="wall-sees-mine" />;
}
