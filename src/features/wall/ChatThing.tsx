// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. A link in a message to music, a book, a game, a board game, art or a film: the thing itself lies on the
// message, as a polaroid lies in a chat.
import { useEffect, useRef, useState } from "react";
import type { WallBackend, WallPiece } from "../../backend/wall";
import { useT } from "../../i18n";
import { askForPhoneTilt } from "../conversation/page/phoneTilt";
import { aspectOf } from "./covers";
import { LookAt } from "./LookAt";
import { pieceOf } from "./look";
import { useNight } from "./night";
import { PieceLink } from "./PieceLink";
import { GlueToOwn } from "./SomebodysWall";
import { Thing } from "./Thing";
import { chatSize } from "./things";
import { useThings } from "./useThings";

export default function ChatThing({ wall, scopeId, link }: { wall: WallBackend; scopeId: string; link: string }) {
  const [piece, setPiece] = useState<WallPiece | null>(null);
  useEffect(() => {
    let current = true;
    void pieceOf(wall, link).then((found) => current && setPiece(found));
    return () => {
      current = false;
    };
  }, [wall, link]);
  return piece && <Lying wall={wall} scopeId={scopeId} piece={piece} />;
}

function Lying({ wall, scopeId, piece }: { wall: WallBackend; scopeId: string; piece: WallPiece }) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [isNear, setNear] = useState(false);
  const night = useNight(root);
  if (!useThings([piece])) return null;
  const { width, height, scale, lean } = chatSize(piece, aspectOf(piece));
  return (
    <div ref={setRoot} className="wall-chat" data-testid="chat-thing">
      <button
        ref={button}
        type="button"
        className="wall-look"
        style={{ width, height, transform: `rotate(${lean}deg)`, visibility: isNear ? "hidden" : undefined }}
        aria-label={t("wall.look-closer", { title: piece.title })}
        data-testid="chat-thing-look"
        onClick={() => {
          askForPhoneTilt();
          setNear(true);
        }}
      >
        <Thing piece={piece} scale={scale} night={night} />
      </button>
      <b>{piece.title}</b>
      {piece.by && <span>{piece.by}</span>}
      {isNear && button.current && (
        <LookAt piece={piece} scale={scale} lean={lean} from={button.current} night={night} onClose={() => setNear(false)}>
          {() => (
            <>
              <PieceLink kind={piece.kind} url={piece.url} />
              <GlueToOwn wall={wall} scopeId={scopeId} piece={piece} />
            </>
          )}
        </LookAt>
      )}
    </div>
  );
}
