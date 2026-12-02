// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupInfoEditSheet.swift, GroupInfoFormSections.swift and
// GroupImageEdit.swift
// An admin changes the group's name, description and picture.
import { useState } from "react";
import type { GroupRecord } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button, Icon, Sheet, TextField } from "../../../ui";
import "../../onboarding/onboarding.css";
import { browserPhotos } from "../../onboarding/photo";
import { ProfilePhotoField } from "../../onboarding/ProfilePhotoField";
import { normalizedName } from "../new/rules";
import { canSaveInfo, descriptionForUpdate, type ImageEdit, type InfoDraft, removing } from "./rules";

export function EditGroupSheet({
  group,
  currentImageSrc,
  busy,
  error,
  onSave,
  onClose,
}: {
  group: GroupRecord;
  /** The picture shown now; null when it cannot be shown. */
  currentImageSrc: string | null;
  busy: boolean;
  error: string | null;
  /** True when everything was saved. */
  onSave: (draft: InfoDraft) => Promise<boolean>;
  onClose: () => void;
}) {
  const t = useT();
  const hasCurrentImage = group.imageHashHex !== null || group.avatarUrl !== null;
  const [draft, setDraft] = useState<InfoDraft>(() => ({
    name: normalizedName(group.name),
    description: descriptionForUpdate(group.description),
    image: { type: "unchanged" },
  }));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const blocked = saving || busy;
  const change = (part: Partial<InfoDraft>) => setDraft((current) => ({ ...current, ...part }));
  const { image } = draft;

  async function save() {
    setFailed(false);
    setSaving(true);
    const saved = await onSave(draft);
    setSaving(false);
    if (saved) onClose();
    else setFailed(true);
  }

  const photo = image.type === "replaced" ? image.photo : null;

  return (
    <Sheet title={t("groupDetails.edit-title")} dismissible={!blocked} onClose={onClose} data-testid="edit-group-sheet">
      <div className="group-details-form">
        <ProfilePhotoField
          name={draft.name}
          icon="users"
          photo={photo}
          published={
            image.type === "unchanged" ? { src: currentImageSrc, exists: hasCurrentImage } : { src: null, exists: false }
          }
          disabled={blocked}
          tools={browserPhotos}
          onChange={(chosen) =>
            change({
              image: chosen
                ? ({ type: "replaced", photo: chosen } satisfies ImageEdit)
                : removing(hasCurrentImage),
            })
          }
        />
        <TextField
          label={t("groupDetails.group-name")}
          value={draft.name}
          onChange={(name) => change({ name })}
          disabled={blocked}
          autoCapitalize="words"
          enterKeyHint="next"
          data-testid="edit-group-name"
          data-autofocus
        />
        <TextField
          label={t("groupDetails.description")}
          value={draft.description}
          onChange={(description) => change({ description })}
          lines={[2, 5]}
          disabled={blocked}
          autoCapitalize="sentences"
          autoCorrect
          data-testid="edit-group-description"
        />
        <p className="group-details-note">{t("groupDetails.edit-footer")}</p>
        {failed && error !== null && (
          <p className="group-details-error" role="alert" data-testid="edit-group-error">
            <Icon name="info" size={20} />
            <span>{error}</span>
          </p>
        )}
        <div className="group-details-actions">
          <Button emphasis="secondary" size="standard" disabled={blocked} data-testid="edit-group-cancel" onClick={onClose}>
            {t("groupDetails.cancel")}
          </Button>
          <Button
            size="standard"
            loading={saving}
            disabled={!canSaveInfo(draft, group, blocked)}
            data-testid="edit-group-save"
            onClick={() => void save()}
          >
            {t("groupDetails.save")}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
