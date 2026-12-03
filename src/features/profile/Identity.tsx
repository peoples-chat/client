// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Profile/ProfileIdentityHeader.swift and
// whitenoise-ios/whitenoise-ios/Components/WNAvatarViewer.swift, drawn as the top of m-contact
import { type ReactNode, type KeyboardEvent, type PointerEvent, useId, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Avatar, CopyChip, Dialog, Icon } from "../../ui";
import { type Crop, fittedCropSide, initialCrop, maximumZoom, moved, type Offset, zoomed } from "../onboarding/cropper";
import { short } from "../settings/account/rules";
import { shortAddress } from "./rules";

/** Who it is: picture, name, address, key, and below them what `children` add. */
export function Identity({
  name,
  publicKey,
  npub,
  src,
  publishedName,
  address,
  verified,
  avatarSize = 92,
  children,
}: {
  /** m-contact's 92, or d-details' 76 in its column. */
  avatarSize?: number;
  name: string;
  publicKey: string;
  npub: string | null;
  src?: string | null;
  /** What somebody with a nickname calls themselves. */
  publishedName?: string | null;
  address?: string | null;
  /** Without it, nothing is said about the address. */
  verified?: boolean;
  children?: ReactNode;
}) {
  const t = useT();
  const [viewing, setViewing] = useState(false);
  const avatar = <Avatar name={name} publicKey={publicKey} src={src} size={avatarSize} />;
  return (
    <div className="profile-identity">
      {src ? (
        <button
          type="button"
          className="profile-picture"
          aria-label={t("profile.view-photo")}
          aria-haspopup="dialog"
          data-testid="view-photo"
          onClick={() => setViewing(true)}
        >
          {avatar}
        </button>
      ) : (
        avatar
      )}
      <h3 className="profile-name" data-testid="profile-name">
        {name}
      </h3>
      {publishedName && <p className="profile-line">{t("profile.published-name", { name: publishedName })}</p>}
      {address && (
        <p className="profile-line" data-testid="profile-address">
          {shortAddress(address)}
          {verified === false && <span className="ui-visually-hidden"> {t("profile.not-verified")}</span>}
        </p>
      )}
      {address && verified && (
        <p className="profile-verified" data-testid="profile-verified">
          <Icon name="shield-check" size={15} stroke={2.2} />
          <span>{t("profile.verified")}</span>
        </p>
      )}
      {npub && <CopyChip value={npub} display={short(npub, 14, 4)} name={t("profile.npub")} />}
      {children}
      {viewing && src && <PhotoViewer src={src} onClose={() => setViewing(false)} />}
    </div>
  );
}

const step = 24;
const arrows: Record<string, Offset> = {
  ArrowLeft: { x: step, y: 0 },
  ArrowRight: { x: -step, y: 0 },
  ArrowUp: { x: 0, y: step },
  ArrowDown: { x: 0, y: -step },
};
const spread = ([a, b]: Offset[]) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0);

/** The picture as large as it fits, to look at closely. */
export function PhotoViewer({ src, onClose }: { src: string; onClose: () => void }) {
  const t = useT();
  const hint = useId();
  const [view, setView] = useState<Crop>(() =>
    initialCrop(fittedCropSide({ width: window.innerWidth * 0.92 - 44, height: window.innerHeight - 260 })),
  );
  const pointers = useRef(new Map<number, Offset>());
  const picture = { width: view.side, height: view.side };
  const zoomBy = (factor: number) => setView((current) => zoomed(current, picture, current.zoom * factor));
  const move = (by: Offset) => setView((current) => moved(current, picture, by));

  const onKeyDown = (event: KeyboardEvent) => {
    const by = arrows[event.key];
    if (by) move(by);
    else if (event.key === "+" || event.key === "=") zoomBy(1.25);
    else if (event.key === "-") zoomBy(1 / 1.25);
    else return;
    event.preventDefault();
  };
  const onPointerMove = (event: PointerEvent) => {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    const apart = spread([...pointers.current.values()]);
    pointers.current.set(event.pointerId, now);
    if (pointers.current.size === 1) move({ x: now.x - before.x, y: now.y - before.y });
    else if (apart > 0) zoomBy(spread([...pointers.current.values()]) / apart);
  };
  const release = (event: PointerEvent) => {
    pointers.current.delete(event.pointerId);
  };

  return (
    <Dialog title={t("profile.photo")} onClose={onClose} data-testid="photo-viewer">
      <div className="photo-viewer">
        {/* Moved with the arrow keys, so it takes the focus. */}
        <div
          className="photo-viewer-picture"
          role="application"
          aria-label={t("profile.photo")}
          aria-describedby={hint}
          tabIndex={0}
          data-autofocus
          data-testid="photo-viewer-picture"
          style={{ width: view.side, height: view.side }}
          onKeyDown={onKeyDown}
          onWheel={(event) => zoomBy(Math.exp(-event.deltaY / 300))}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          }}
          onPointerMove={onPointerMove}
          onPointerUp={release}
          onPointerCancel={release}
        >
          <img
            src={src}
            alt=""
            draggable={false}
            style={{ transform: `translate(${view.offset.x}px, ${view.offset.y}px) scale(${view.zoom})` }}
          />
        </div>
        <p id={hint} className="ui-visually-hidden">
          {t("profile.photo-hint")}
        </p>
        <input
          type="range"
          className="crop-zoom"
          aria-label={t("onboarding.zoom")}
          aria-valuetext={`${Math.round(view.zoom * 100)} %`}
          min={1}
          max={maximumZoom}
          step={0.01}
          value={view.zoom}
          data-testid="photo-viewer-zoom"
          onChange={(event) => {
            const zoom = event.target.valueAsNumber;
            setView((current) => zoomed(current, picture, zoom));
          }}
        />
      </div>
    </Dialog>
  );
}
