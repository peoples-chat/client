// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNPhotoMenu.swift, WNPhotoSourcePicker.swift and
// PhotoSelectionFailureAlert.swift
import { useEffect, useRef, useState } from "react";
import { type MessageKey, useT } from "../../i18n";
import { Avatar, ConfirmDialog, IconButton, Menu, Spinner } from "../../ui";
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
  photo,
  disabled,
  tools,
  onChange,
}: {
  name: string;
  photo: ProfilePhoto | null;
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
  const input = useRef<HTMLInputElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const newest = useRef(0);
  const refocus = useRef(false);

  useEffect(
    () => () => {
      newest.current += 1;
    },
    [],
  );
  useEffect(() => () => source?.release(), [source]);

  // With the photo comes or goes the menu, and the button that had the focus with it.
  const hasPhoto = photo !== null;
  useEffect(() => {
    if (!refocus.current || source || disabled) return;
    refocus.current = false;
    controls.current?.querySelector<HTMLElement>(`button[aria-haspopup="${hasPhoto ? "menu" : "dialog"}"]`)?.focus();
  }, [hasPhoto, source, disabled]);

  const choose = () => input.current?.click();

  const open = async (file: File) => {
    newest.current += 1;
    const own = newest.current;
    setOpening(true);
    try {
      const opened = await tools.open(file);
      if (own === newest.current) setSource(opened);
      else opened.release();
    } catch (error) {
      if (own === newest.current) setFailure({ kind: photoFailure(error), retry: () => void open(file) });
    } finally {
      if (own === newest.current) setOpening(false);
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
    <div className="profile-photo" ref={controls}>
      <Avatar name={name} tone="green" size={96} src={photo && photoUrl(photo)} />
      {opening && (
        <span className="profile-photo-opening" role="status">
          <Spinner size={28} />
          <span className="ui-visually-hidden">{t("ui.loading")}</span>
        </span>
      )}
      <div className="profile-photo-button">
        {hasPhoto && !disabled && !opening ? (
          <Menu
            label={label}
            icon="camera"
            items={[
              { id: "choose", label: t("onboarding.choose-photo"), icon: "picture" },
              { id: "remove", label: t("onboarding.remove-photo"), icon: "trash", danger: true },
            ]}
            onSelect={(id) => (id === "choose" ? choose() : remove())}
            data-testid="photo"
          />
        ) : (
          <IconButton
            icon="camera"
            size={18}
            label={label}
            popup="dialog"
            disabled={disabled || opening}
            onClick={choose}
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
