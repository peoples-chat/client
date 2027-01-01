// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNPhotoMenu.swift, WNPhotoSourcePicker.swift and
// PhotoSelectionFailureAlert.swift; Take photo after whitenoise-android/app/src/main/res/values/camera_strings.xml
// On a Mac, Choose from Photos and Choose from Files as WNPhotoMenu.swift's chooseFromPhotos and chooseFromFiles (#1095)
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { useOptionalBackend } from "../../backend/context";
import { clearOriginal, loadOriginal, saveOriginal, stampOriginalSrc } from "../../backend/originals";
import { type MessageKey, useT } from "../../i18n";
import { Avatar, ConfirmDialog, IconButton, type IconName, Menu, type MenuItem, Spinner, toasts } from "../../ui";
import { useShareCapability } from "../share/useShareCapability";
import { CropEditor } from "./CropEditor";
import type { Crop } from "./cropper";
import {
  type CropSource,
  canRetry,
  PhotoError,
  type PhotoFailure,
  type PhotoMenuAction,
  type PhotoSource,
  type PhotoTools,
  photoFailure,
  photoMenu,
  photoUrl,
  pickedPhotoFile,
} from "./photo";
import type { ProfilePhoto } from "./service";
import type { Stamp } from "../../ui/stamp";

const sourceOf: Record<Exclude<PhotoMenuAction, "remove">, PhotoSource> = {
  camera: "camera",
  photos: "photos",
  choose: "library",
};

const failureText: Record<PhotoFailure, MessageKey> = {
  tooLarge: "onboarding.photo-too-large",
  unsupported: "onboarding.photo-unsupported",
  preparation: "onboarding.photo-preparation",
  storage: "onboarding.photo-storage",
};

export function ProfilePhotoField({
  name,
  icon,
  photo,
  published,
  publicKey,
  size = 96,
  group = false,
  busy,
  confirmsPublicUpload = false,
  disabled,
  camera = false,
  tools,
  onChange,
  stamp,
}: {
  name: string;
  /** In place of the name's initials. */
  icon?: IconName;
  photo: ProfilePhoto | null;
  /** In place of `photo`: one that is at an address already. `src` is null when it cannot be shown. */
  published?: { src: string | null; exists: boolean };
  publicKey?: string;
  size?: number;
  /** The picture of a group: a square stamp. */
  group?: boolean;
  /** What is being done with the last choice, such as the upload. */
  busy?: string;
  /** Says before a photo is chosen that anybody will be able to see it. */
  confirmsPublicUpload?: boolean;
  disabled: boolean;
  /** Offers Take photo: the system's camera, through the web view's file field (`hasCamera`). */
  camera?: boolean;
  tools: PhotoTools;
  /** Throws when the photo, or that there is none, could not be kept. */
  onChange: (photo: ProfilePhoto | null) => void | Promise<void>;
  /** The one chosen beside it, shown while there is no photo. */
  stamp?: Stamp;
}) {
  const t = useT();
  const backend = useOptionalBackend();
  // The Mac's Photos picker, besides the open panel (#1095). Elsewhere the file field is all: a phone's offers its photos.
  const photos = useShareCapability().pickPhoto && backend !== null;
  const [editing, setEditing] = useState<{ source: CropSource; file: File; initial?: Crop } | null>(null);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<{ kind: PhotoFailure; retry?: () => void } | null>(null);
  const [removalFailed, setRemovalFailed] = useState(false);
  const [confirming, setConfirming] = useState<PhotoSource | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const newest = useRef(0);
  const refocus = useRef(false);
  const lastOriginal = useRef<{ file: File; crop: Crop } | null>(null);
  const storageKey = publicKey ? (group ? `group:${publicKey}` : publicKey) : null;
  /** The core keeps the file a picture was cut from. Without a back end only this field does, while it is shown. */
  const originals = backend?.commands ?? null;

  // Gone, and not only left by strict mode, which comes back: a photo can have been chosen before that.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  useEffect(() => () => editing?.source.release(), [editing]);

  // Once an uploaded picture gets its new address, tie the kept original to it.
  useEffect(() => {
    if (originals && storageKey && published?.src) void stampOriginalSrc(originals, storageKey, published.src);
  }, [originals, storageKey, published?.src]);

  // With the photo comes or goes the menu, and the button that had the focus with it.
  const hasPhoto = photo !== null || (published?.exists ?? false);
  const blocked = disabled || opening || busy !== undefined;
  const hasMenu = hasPhoto || camera || photos;
  useEffect(() => {
    if (!refocus.current || editing || blocked) return;
    refocus.current = false;
    controls.current?.querySelector<HTMLElement>(`.profile-photo-button button[aria-haspopup="${hasMenu ? "menu" : "dialog"}"]`)?.focus();
  }, [hasMenu, editing, blocked]);

  // Where the last photo came from: Choose another goes back there.
  const lastSource = useRef<PhotoSource>("library");
  // The system's picker or camera opens only from the press itself, so the field is pressed in the same task. The Mac's
  // Photos picker is the back end's, which needs no press.
  const pick = (from: PhotoSource) => {
    lastSource.current = from;
    if (from === "photos") void fromPhotos();
    else (from === "camera" ? cameraInput : input).current?.click();
  };
  const choose = () => pick(lastSource.current === "photos" && photos ? "photos" : "library");
  const ask = (from: PhotoSource) => (confirmsPublicUpload ? setConfirming(from) : pick(from));

  const open = async (file: File, initial?: Crop) => {
    newest.current += 1;
    const own = newest.current;
    const isWanted = () => shown.current && own === newest.current;
    setOpening(true);
    try {
      const opened = await tools.open(file);
      if (isWanted()) setEditing({ source: opened, file, initial });
      else opened.release();
    } catch (error) {
      if (isWanted()) setFailure({ kind: photoFailure(error), retry: () => void open(file, initial) });
    } finally {
      if (isWanted()) setOpening(false);
    }
  };

  // Clicking the current photo opens the crop editor again: with the uncropped original and previous crop when this device
  // has them (so the user can zoom back out), otherwise with the shown photo.
  const currentSrc = photo ? photoUrl(photo) : (published?.src ?? null);
  const editCurrent = async () => {
    if (blocked || !currentSrc) return;
    if (lastOriginal.current) {
      await open(lastOriginal.current.file, lastOriginal.current.crop);
      return;
    }
    if (originals && storageKey) {
      const saved = await loadOriginal(originals, storageKey);
      const matches = saved !== null && (photo !== null || saved.pending || saved.src === null || saved.src === published?.src);
      if (matches) {
        const file = new File([saved.blob], "photo.jpg", { type: saved.blob.type || "image/jpeg" });
        await open(file, saved.crop);
        return;
      }
    }
    if (photo) {
      const raw = atob(photo.data);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      await open(new File([bytes], "photo.jpg", { type: photo.mediaType || "image/jpeg" }));
      return;
    }
    newest.current += 1;
    const own = newest.current;
    const isWanted = () => shown.current && own === newest.current;
    setOpening(true);
    let file: File | null = null;
    try {
      const response = await fetch(currentSrc);
      if (!response.ok) throw new PhotoError("preparation");
      const blob = await response.blob();
      if (!isWanted()) return;
      file = new File([blob], "photo.jpg", { type: blob.type || "image/jpeg" });
    } catch (error) {
      if (isWanted()) setFailure({ kind: photoFailure(error), retry: () => void editCurrent() });
    } finally {
      if (isWanted() && !file) setOpening(false);
    }
    if (file) await open(file);
  };

  // The picture the Photos picker gave goes through the same crop and checks as a file. While the picker is open, and
  // while it copies a photo from iCloud, the field waits.
  const fromPhotos = async () => {
    if (!backend) return;
    newest.current += 1;
    const own = newest.current;
    const isWanted = () => shown.current && own === newest.current;
    setOpening(true);
    let file: File | null = null;
    try {
      const answer = await backend.commands.pickPhoto();
      if (!isWanted()) return;
      if (answer.type === "picked") file = pickedPhotoFile(answer);
      else if (answer.type === "tooLarge") setFailure({ kind: "tooLarge" });
      else if (answer.type !== "cancelled") toasts.error({ title: t("share.picker-failed") });
    } catch {
      if (isWanted()) toasts.error({ title: t("share.picker-failed") });
    } finally {
      if (isWanted() && !file) setOpening(false);
    }
    if (file) await open(file);
  };

  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // The same file can be chosen again.
    event.target.value = "";
    if (file) void open(file);
  };

  const menuItems: { [Id in PhotoMenuAction]: MenuItem<Id> } = {
    camera: { id: "camera", label: t("onboarding.take-photo"), icon: "camera" },
    photos: { id: "photos", label: t("onboarding.choose-from-photos"), icon: "picture" },
    choose: photos
      ? { id: "choose", label: t("onboarding.choose-from-files"), icon: "folder" }
      : { id: "choose", label: t("onboarding.choose-photo"), icon: "picture" },
    remove: { id: "remove", label: t("onboarding.remove-photo"), icon: "trash", danger: true },
  };

  const remove = async () => {
    // Before the answer: the menu goes with the photo when the answer comes.
    refocus.current = true;
    try {
      await onChange(null);
      lastOriginal.current = null;
      if (originals && storageKey) void clearOriginal(originals, storageKey);
    } catch {
      refocus.current = false;
      setRemovalFailed(true);
    }
  };

  const label = t(hasPhoto ? "onboarding.change-photo" : "onboarding.choose-photo");
  const avatar = (
    <Avatar
      name={name}
      icon={icon}
      publicKey={publicKey}
      tone={publicKey === undefined ? "green" : undefined}
      size={size}
      group={group}
      stamp={stamp}
      src={currentSrc}
    />
  );
  return (
    <div className="profile-photo" ref={controls} style={{ width: size, height: size }}>
      {currentSrc ? (
        <button
          type="button"
          className={group ? "profile-photo-preview profile-photo-preview-group" : "profile-photo-preview"}
          aria-label={t("onboarding.crop-image")}
          aria-haspopup="dialog"
          disabled={blocked}
          data-testid="photo-edit"
          onClick={() => void editCurrent()}
        >
          {avatar}
        </button>
      ) : (
        avatar
      )}
      {(opening || busy !== undefined) && (
        <span className="profile-photo-opening" role="status">
          <Spinner size={28} />
          <span className="ui-visually-hidden">{busy ?? t("ui.loading")}</span>
        </span>
      )}
      <div className="profile-photo-button">
        {hasMenu && !blocked ? (
          <Menu
            label={label}
            icon="camera"
            items={photoMenu({ camera, photos, hasPhoto }).map((id) => menuItems[id])}
            onSelect={(id) => (id === "remove" ? void remove() : ask(sourceOf[id]))}
            data-testid="photo"
          />
        ) : (
          <IconButton
            icon="camera"
            size={18}
            label={label}
            popup="dialog"
            disabled={blocked}
            onClick={() => ask("library")}
            data-testid="photo"
          />
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        aria-label={label}
        data-testid="photo-file"
        onChange={picked}
      />
      {camera && (
        <input
          ref={cameraInput}
          type="file"
          accept="image/*"
          // The front camera: a photo of oneself.
          capture="user"
          hidden
          aria-label={t("onboarding.take-photo")}
          data-testid="photo-camera"
          onChange={picked}
        />
      )}

      {confirming && (
        <ConfirmDialog
          title={t("profile.public-photo")}
          message={t("profile.public-photo-message")}
          action={{ label: t("profile.continue") }}
          onConfirm={() => pick(confirming)}
          onClose={() => setConfirming(null)}
          data-testid="public-photo"
        />
      )}
      {editing && (
        <CropEditor
          source={editing.source}
          tools={tools}
          initial={editing.initial}
          onCrop={async (cropped, crop) => {
            await onChange(cropped);
            lastOriginal.current = { file: editing.file, crop };
            if (originals && storageKey) {
              void saveOriginal(originals, storageKey, {
                blob: editing.file,
                crop,
                src: published?.src ?? null,
                pending: published !== undefined,
              });
            }
            refocus.current = true;
          }}
          onClose={() => setEditing(null)}
          onChooseAnother={() => {
            setEditing(null);
            choose();
          }}
        />
      )}
      {failure && (
        <PhotoFailureDialog
          failure={failure.kind}
          onRetry={failure.retry}
          onChooseAnother={choose}
          onClose={() => setFailure(null)}
        />
      )}
      {removalFailed && (
        <ConfirmDialog
          title={t("onboarding.could-not-remove-photo")}
          message={t("onboarding.failure-draft-storage")}
          action={{ label: t("ui.retry") }}
          cancelLabel={t("ui.close")}
          onConfirm={remove}
          onClose={() => setRemovalFailed(false)}
          data-testid="photo-failure"
        />
      )}
    </div>
  );
}

export function PhotoFailureDialog({
  failure,
  onRetry,
  onChooseAnother,
  onClose,
}: {
  failure: PhotoFailure;
  onRetry?: () => void;
  onChooseAnother: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const retries = canRetry(failure) && onRetry !== undefined;
  return (
    <ConfirmDialog
      title={t("onboarding.could-not-add-photo")}
      message={t(failureText[failure])}
      action={{ label: t(retries ? "ui.retry" : "onboarding.choose-another-photo") }}
      cancelLabel={t("ui.close")}
      onConfirm={retries ? onRetry : onChooseAnother}
      onClose={onClose}
      data-testid="photo-failure"
    />
  );
}
