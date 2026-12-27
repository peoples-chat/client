// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Gluing something on: a link is enough, and it brings its title, its maker and its cover. All of it can
// be written over, and without a link it is filled in by hand.
import { useEffect, useRef, useState } from "react";
import { type WallBackend, type WallKind, wallKinds, type WallPiece } from "../../backend/wall";
import { useT } from "../../i18n";
import type { MessageKey } from "../../i18n/translate";
import { Button, FilterChips, Icon, Sheet, TextField, toasts } from "../../ui";
import { aspectOf, smallCover } from "./covers";
import { guess, linkIn, siteOf } from "./links";
import { longest, look } from "./look";
import { useNight } from "./night";
import { Thing } from "./Thing";
import { dimensions } from "./things";
import { useThings } from "./useThings";

const kindNames: Readonly<Record<WallKind, MessageKey>> = {
  music: "wall.kind-music",
  game: "wall.kind-game",
  art: "wall.kind-art",
  film: "wall.kind-film",
  book: "wall.kind-book",
  board: "wall.kind-board",
};
type Field = "kind" | "title" | "by" | "cover";

export function GlueSheet({
  wall,
  piece,
  onGlue,
  onClose,
}: {
  wall: WallBackend;
  /** The one that is changed, or a new one. */
  piece: WallPiece | null;
  onGlue: (piece: WallPiece) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<WallPiece>(
    () => piece ?? { id: crypto.randomUUID(), kind: "music", title: "", by: "", why: "", url: null, cover: null, size: null },
  );
  const [address, setAddress] = useState(piece?.url ?? "");
  const [state, setState] = useState<"idle" | "looking" | "no-title" | "no-cover">("idle");
  /** What the person said themselves: a link does not write over it. */
  const own = useRef(new Set<Field>());
  const picker = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<HTMLDivElement | null>(null);
  const night = useNight(preview);
  const ready = useThings([draft]);

  const change = (field: Field, value: Partial<WallPiece>) => {
    own.current.add(field);
    setDraft((before) => ({ ...before, ...value }));
  };

  const started = useRef(address);
  useEffect(() => {
    if (address === started.current) return;
    started.current = address;
    const url = linkIn(address);
    if (!url) {
      setState("idle");
      return;
    }
    let current = true;
    setState("looking");
    const timer = setTimeout(async () => {
      const found = await look(wall, url);
      if (!current) return;
      const guessed = guess(url);
      const title = found?.title || guessed.title.slice(0, longest.title);
      const by = found?.by || (found?.title ? "" : guessed.by.slice(0, longest.by));
      const kept = own.current;
      setDraft((before) => ({
        ...before,
        url: url.href,
        kind: kept.has("kind") ? before.kind : (found?.kind ?? siteOf(url)?.kind ?? before.kind),
        title: kept.has("title") ? before.title : title,
        by: kept.has("by") ? before.by : by,
        cover: kept.has("cover") ? before.cover : (found?.cover ?? null),
        size: found?.size ?? null,
      }));
      setState(!title && !kept.has("title") ? "no-title" : !found?.cover && !kept.has("cover") ? "no-cover" : "idle");
    }, 450);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [address, wall]);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    try {
      change("cover", { cover: await smallCover(file) });
      setState("idle");
    } catch {
      toasts.error({ title: t("wall.no-picture") });
    }
  };

  const link = linkIn(address);
  const problem = address.trim() !== "" && !link ? t("wall.no-link") : undefined;
  const site = link ? (siteOf(link)?.name ?? link.hostname) : "";
  const helper =
    state === "looking" ? t("wall.looking") : state === "no-title" ? t("wall.no-title") : state === "no-cover" ? t("wall.no-cover", { site }) : t("wall.link-helper");
  const size = dimensions(draft, aspectOf(draft));
  const canGlue = state !== "looking" && problem === undefined && draft.title.trim() !== "" && (draft.kind !== "art" || draft.cover !== null);
  const glue = () =>
    onGlue({ ...draft, title: draft.title.trim(), by: draft.by.trim(), why: draft.why.trim(), url: link?.href ?? null });
  return (
    <Sheet title={t(piece ? "wall.change" : "wall.glue")} onClose={onClose} data-testid="wall-glue">
      <form
        className="wall-glue"
        onSubmit={(event) => {
          event.preventDefault();
          if (canGlue) glue();
        }}
      >
        <div ref={setPreview} className="wall-preview" aria-hidden="true">
          {ready && <Thing piece={draft} scale={Math.min(190 / size.width, 168 / size.height)} night={night} still />}
        </div>
        <TextField label={t("wall.link")} value={address} onChange={setAddress} error={problem} helper={helper} maxLength={1000} data-testid="wall-link" />
        <FilterChips
          label={t("wall.what")}
          options={wallKinds.map((kind) => ({ value: kind, label: t(kindNames[kind]) }))}
          value={draft.kind}
          onChange={(kind) => change("kind", { kind: kind as WallKind })}
        />
        <TextField label={t("wall.title")} value={draft.title} onChange={(title) => change("title", { title })} maxLength={longest.title} autoCapitalize="sentences" data-testid="wall-title" />
        <TextField label={t("wall.by")} value={draft.by} onChange={(by) => change("by", { by })} maxLength={longest.by} autoCapitalize="words" data-testid="wall-by" />
        <TextField
          label={t("wall.why")}
          value={draft.why}
          onChange={(why) => setDraft((before) => ({ ...before, why }))}
          maxLength={longest.why}
          autoCapitalize="sentences"
          autoCorrect
          data-testid="wall-why"
        />
        <input ref={picker} type="file" accept="image/*" hidden data-testid="wall-cover" onChange={(event) => void choose(event.target.files?.[0])} />
        <Button emphasis="secondary" size="standard" icon="picture" onClick={() => picker.current?.click()}>
          {t(draft.cover === null ? "wall.choose-cover" : "wall.other-cover")}
        </Button>
        <Button type="submit" disabled={!canGlue} data-testid="wall-glue-on">
          {t(piece ? "wall.done" : "wall.glue-on")}
        </Button>
        <p className="wall-hint">
          <Icon name="info" size={16} /> {t("wall.link-privacy")}
        </p>
      </form>
    </Sheet>
  );
}
