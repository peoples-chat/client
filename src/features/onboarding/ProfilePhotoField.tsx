// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNPhotoMenu.swift, WNPhotoSourcePicker.swift and
// PhotoSelectionFailureAlert.swift
import { useEffect, useRef, useState } from "react";
import { type MessageKey, useT } from "../../i18n";
import { Avatar, ConfirmDialog, IconButton, type IconName, Menu, Spinner } from "../../ui";
import { CropEditor } from "./CropEditor";
import { type CropSource, canRetry, type PhotoFailure, type PhotoTools, photoFailure, photoUrl } from "./photo";
import type { ProfilePhoto } from "./service";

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
  busy,
  confirmsPublicUpload = false,
  disabled,
  tools,
  onChange,
}: {
  name: string;
  /** In place of the name's initials. */
  icon?: IconName;
  photo: ProfilePhoto | null;
  /** In place of `photo`: one that is at an address already. `src` is null when it cannot be shown. */
  published?: { src: string | null; exists: boolean };
  publicKey?: string;
  size?: number;
  /** What is being done with the last choice, such as the upload. */
  busy?: string;
  /** Says before a photo is chosen that anybody will be able to see it. */
  confirmsPublicUpload?: boolean;
  disabled: boolean;
  tools: PhotoTools;
  /** Throws when the photo, or that there is none, could not be kept. */
  onChange: (photo: ProfilePhoto | null) => void;
}) {
  const t = useT();
  const [source, setSource] = useState<CropSource | null>(null);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<{ kind: PhotoFailure; retry?: () => void } | null>(null);
  const [removalFailed, setRemovalFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const newest = useRef(0);
  const refocus = useRef(false);

  // Gone, and not only left by strict mode, which comes back: a photo can have been chosen before that.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  useEffect(() => () => source?.release(), [source]);

  // With the photo comes or goes the menu, and the button that had the focus with it.
  const hasPhoto = photo !== null || (published?.exists ?? false);
  const blocked = disabled || opening || busy !== undefined;
  useEffect(() => {
    if (!refocus.current || source || blocked) return;
    refocus.current = false;
    controls.current?.querySelector<HTMLElement>(`button[aria-haspopup="${hasPhoto ? "menu" : "dialog"}"]`)?.focus();
  }, [hasPhoto, source, blocked]);

  const choose = () => input.current?.click();
  const ask = () => (confirmsPublicUpload ? setConfirming(true) : choose());

  const open = async (file: File) => {
    newest.current += 1;
    const own = newest.current;
    const isWanted = () => shown.current && own === newest.current;
    setOpening(true);
    try {
      const opened = await tools.open(file);
      if (isWanted()) setSource(opened);
      else opened.release();
    } catch (error) {
      if (isWanted()) setFailure({ kind: photoFailure(error), retry: () => void open(file) });
    } finally {
      if (isWanted()) setOpening(false);
    }
  };

  const remove = () => {
    try {
      onChange(null);
      refocus.current = true;
    } catch {
      setRemovalFailed(true);
    }
  };

  const label = t(hasPhoto ? "onboarding.change-photo" : "onboarding.choose-photo");
  return (
    <div className="profile-photo" ref={controls} style={{ width: size, height: size }}>
      <Avatar
        name={name}
        icon={icon}
        publicKey={publicKey}
        tone={publicKey === undefined ? "green" : undefined}
        size={size}
        src={photo ? photoUrl(photo) : published?.src}
      />
      {(opening || busy !== undefined) && (
        <span className="profile-photo-opening" role="status">
          <Spinner size={28} />
          <span className="ui-visually-hidden">{busy ?? t("ui.loading")}</span>
        </span>
      )}
      <div className="profile-photo-button">
        {hasPhoto && !blocked ? (
          <Menu
            label={label}
            icon="camera"
            items={[
              { id: "choose", label: t("onboarding.choose-photo"), icon: "picture" },
              { id: "remove", label: t("onboarding.remove-photo"), icon: "trash", danger: true },
            ]}
            onSelect={(id) => (id === "choose" ? ask() : remove())}
            data-testid="photo"
          />
        ) : (
          <IconButton
            icon="camera"
            size={18}
            label={label}
            popup="dialog"
            disabled={blocked}
            onClick={ask}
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
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file can be chosen again.
          event.target.value = "";
          if (file) void open(file);
        }}
      />

      {confirming && (
        <ConfirmDialog
          title={t("profile.public-photo")}
          message={t("profile.public-photo-message")}
          action={{ label: t("profile.continue") }}
          onConfirm={choose}
          onClose={() => setConfirming(false)}
          data-testid="public-photo"
        />
      )}
      {source && (
        <CropEditor
          source={source}
          tools={tools}
          onCrop={(cropped) => {
            onChange(cropped);
            refocus.current = true;
          }}
          onClose={() => setSource(null)}
          onChooseAnother={() => {
            setSource(null);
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
