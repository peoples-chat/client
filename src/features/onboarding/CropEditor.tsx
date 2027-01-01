// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AvatarImageCropEditor.swift, with the slider of
// whitenoise-mac/whitenoise-mac/Features/AvatarCrop/AvatarCropSheet.swift
import { type KeyboardEvent, type PointerEvent, useEffect, useId, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Button, Dialog } from "../../ui";
import { type Crop, displayedSize, fittedCropSide, initialCrop, maximumZoom, moved, type Offset, resized, zoomed } from "./cropper";
import { type CropSource, type PhotoFailure, type PhotoTools, photoFailure } from "./photo";
import { PhotoFailureDialog } from "./ProfilePhotoField";
import type { ProfilePhoto } from "./service";

const arrowStep = 10;
const arrows: Record<string, Offset> = {
  ArrowLeft: { x: -arrowStep, y: 0 },
  ArrowRight: { x: arrowStep, y: 0 },
  ArrowUp: { x: 0, y: -arrowStep },
  ArrowDown: { x: 0, y: arrowStep },
};

/** What a dialog leaves for the square, beside its title, hint, slider and button. */
const availableSide = () => fittedCropSide({ width: window.innerWidth * 0.92 - 44, height: window.innerHeight - 280 });

const distance = ([a, b]: Offset[]) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0);

export function CropEditor({
  source,
  tools,
  initial,
  onCrop,
  onClose,
  onChooseAnother,
}: {
  source: CropSource;
  tools: PhotoTools;
  /** Starting zoom and framing when re-editing a photo that was already cropped. */
  initial?: Crop;
  /** Throws when the photo could not be kept. */
  /** A photo that cannot be kept throws, or rejects, with a `PhotoStorageError`. */
  onCrop: (photo: ProfilePhoto, crop: Crop) => void | Promise<void>;
  onClose: () => void;
  onChooseAnother: () => void;
}) {
  const t = useT();
  const hint = useId();
  const [crop, setCrop] = useState<Crop>(() =>
    initial ? resized(initial, source, availableSide()) : initialCrop(availableSide()),
  );
  const [preparing, setPreparing] = useState(false);
  const [failure, setFailure] = useState<PhotoFailure | null>(null);
  const pointers = useRef(new Map<number, Offset>());
  const shown = useRef(true);

  useEffect(() => {
    shown.current = true;
    const resize = () => setCrop((current) => resized(current, source, availableSide()));
    window.addEventListener("resize", resize);
    return () => {
      shown.current = false;
      window.removeEventListener("resize", resize);
    };
  }, [source]);

  const move = (by: Offset) => {
    if (!preparing) setCrop((current) => moved(current, source, by));
  };
  const zoomBy = (factor: number) => {
    if (!preparing) setCrop((current) => zoomed(current, source, current.zoom * factor));
  };

  const onPointerMove = (event: PointerEvent) => {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    const spread = distance([...pointers.current.values()]);
    pointers.current.set(event.pointerId, now);
    if (pointers.current.size === 1) move({ x: now.x - before.x, y: now.y - before.y });
    else if (spread > 0) zoomBy(distance([...pointers.current.values()]) / spread);
  };
  const onPointerEnd = (event: PointerEvent) => {
    pointers.current.delete(event.pointerId);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const by = arrows[event.key];
    if (by) move(by);
    else if (event.key === "+" || event.key === "=") zoomBy(1.1);
    else if (event.key === "-") zoomBy(1 / 1.1);
    else return;
    event.preventDefault();
  };

  const finish = async () => {
    setPreparing(true);
    try {
      const photo = await tools.crop(source, crop);
      if (!shown.current) return;
      await onCrop(photo, crop);
      onClose();
    } catch (error) {
      if (!shown.current) return;
      setPreparing(false);
      setFailure(photoFailure(error));
    }
  };

  const size = displayedSize(source, crop);
  return (
    <Dialog title={t("onboarding.crop-image")} onClose={onClose} dismissible={!preparing} data-testid="crop">
      <div className="crop">
        {/* Moved with the arrow keys, so it takes the focus. */}
        <div
          className="crop-canvas"
          role="application"
          aria-label={t("onboarding.crop-image")}
          aria-describedby={hint}
          tabIndex={0}
          style={{ width: crop.side, height: crop.side }}
          data-testid="crop-canvas"
          onKeyDown={onKeyDown}
          onWheel={(event) => zoomBy(Math.exp(-event.deltaY / 300))}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
        >
          <img
            src={source.url}
            alt=""
            draggable={false}
            data-testid="crop-image"
            style={{
              width: size.width,
              height: size.height,
              transform: `translate(-50%, -50%) translate(${crop.offset.x}px, ${crop.offset.y}px)`,
            }}
          />
          <span className="crop-circle" />
        </div>
        <p id={hint} className="crop-hint">
          {t("onboarding.crop-hint")}
        </p>
        <input
          type="range"
          className="crop-zoom"
          aria-label={t("onboarding.zoom")}
          aria-valuetext={`${Math.round(crop.zoom * 100)} %`}
          min={1}
          max={maximumZoom}
          step={0.01}
          value={crop.zoom}
          disabled={preparing}
          data-testid="crop-zoom"
          onChange={(event) => {
            const zoom = event.target.valueAsNumber;
            setCrop((current) => zoomed(current, source, zoom));
          }}
        />
        <Button loading={preparing} data-autofocus data-testid="crop-done" onClick={() => void finish()}>
          {t("onboarding.done")}
        </Button>
      </div>
      {failure && (
        <PhotoFailureDialog
          failure={failure}
          onRetry={() => void finish()}
          onChooseAnother={onChooseAnother}
          onClose={() => setFailure(null)}
        />
      )}
    </Dialog>
  );
}
