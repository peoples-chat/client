// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileEditView.swift, ProfileEditForm.swift and
// Components/WNProfileFormSections.swift; the camera button on the shown profile after whitenoise-android's
// ui/profile/ProfileEditScreen.kt (ProfileHeroHeader, onEditPicture). Layout: m-profile
// The own profile among the settings: shown, and edited on request.
import { type RefObject, useEffect, useRef, useState } from "react";
import type { AccountItem } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { profilePictureSrc } from "../../backend/people";
import { useT, userFacingError } from "../../i18n";
import { Button, ConfirmDialog, ErrorState, LoadingState, TextField } from "../../ui";
import { useChatScope } from "../chats/useChats";
import "../onboarding/onboarding.css";
import { PrivacyNote } from "../onboarding/PrivacyNote";
import { browserPhotos, hasCamera } from "../onboarding/photo";
import { ProfilePhotoField } from "../onboarding/ProfilePhotoField";
import { imageUrl } from "../onboarding/sanitize";
import { nameOf } from "../settings/account/rules";
import { useAccounts } from "../settings/account/useAccounts";
import "./profile.css";
import { CodeAndLink, ShareProfileSheet } from "./ShareProfile";
import { useProfileEditor } from "./useProfileEditor";

export function OwnProfilePage() {
  const t = useT();
  const { state, reload } = useAccounts();
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") {
    return <ErrorState title={t("profile.load-failed")} message={userFacingError(state.error)} onRetry={reload} />;
  }
  if (!state.active) return <p className="settings-hint">{t("accountSettings.no-active-account")}</p>;
  // Nothing of one account's profile stays for another.
  return <OwnProfile key={state.active.label} account={state.active} />;
}

function OwnProfile({ account }: { account: AccountItem }) {
  const t = useT();
  const editor = useProfileEditor(account);
  const wasEdited = useRef(false);
  useEffect(() => {
    if (editor.editing) wasEdited.current = true;
  }, [editor.editing]);
  if (editor.phase === "loading") return <LoadingState />;
  if (editor.phase === "failed") return <ErrorState title={t("profile.load-failed")} onRetry={editor.reload} />;
  return editor.editing ? (
    <EditedProfile account={account} editor={editor} />
  ) : (
    <ShownProfile account={account} editor={editor} wasEdited={wasEdited} />
  );
}

interface ProfileProps {
  account: AccountItem;
  editor: ReturnType<typeof useProfileEditor>;
}

/** The picture the draft names, when it may be shown. */
function usePicture(address: string): string | null {
  const backend = useBackend();
  const { state } = useChatScope();
  const scopeId = state.status === "ready" ? state.data?.scopeId : undefined;
  return scopeId === undefined ? null : profilePictureSrc(backend, scopeId, imageUrl(address));
}

function ShownProfile({ account, editor, wasEdited }: ProfileProps & { wasEdited: RefObject<boolean> }) {
  const t = useT();
  const { draft } = editor;
  const [sharing, setSharing] = useState(false);
  const name = draft.displayName || nameOf(account);
  const src = usePicture(draft.picture);
  const edit = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The button that had the focus went with the form.
    if (wasEdited.current) edit.current?.focus({ preventScroll: true });
    wasEdited.current = false;
  }, [wasEdited]);
  const fields = [
    { id: "name", label: t("profile.name"), text: draft.displayName, placeholder: t("profile.name") },
    { id: "address", label: t("profile.address"), text: draft.nip05, placeholder: t("profile.none") },
    { id: "about", label: t("profile.about"), text: draft.about, placeholder: t("profile.none") },
  ];
  return (
    <div className="own-profile" data-testid="own-profile">
      {/* The design's camera button (m-profile): the photo changes without the form, and is published at once. */}
      <PhotoField account={account} editor={editor} name={name} src={src} />
      <PhotoDialogs editor={editor} />
      <dl className="own-profile-fields">
        {fields.map(({ id, label, text, placeholder }) => (
          <div key={id} className="ui-field">
            <dt className="ui-field-label">{label}</dt>
            <dd className={text ? "own-profile-value" : "own-profile-value own-profile-none"} data-testid={`shown-${id}`}>
              {text || placeholder}
            </dd>
          </div>
        ))}
      </dl>
      <Button
        ref={edit}
        size="standard"
        emphasis="secondary"
        icon="pencil"
        disabled={editor.publishing || editor.uploading}
        data-testid="edit-profile"
        onClick={editor.begin}
      >
        {t("profile.edit")}
      </Button>
      {account.npub && <CodeAndLink npub={account.npub} onOpen={() => setSharing(true)} />}
      {sharing && <ShareProfileSheet onClose={() => setSharing(false)} />}
    </div>
  );
}

function EditedProfile({ account, editor }: ProfileProps) {
  const t = useT();
  const { draft, publishing, uploading } = editor;
  const address = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const about = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.querySelector<HTMLElement>("[data-testid=edit-name]")?.focus({ preventScroll: true });
  }, []);
  const src = usePicture(draft.picture);
  const save = () => {
    if (editor.save()) address.current?.focus();
  };
  return (
    <form
      ref={form}
      className="own-profile"
      aria-label={t("profile.own")}
      data-testid="edited-profile"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <PhotoField account={account} editor={editor} name={draft.displayName || nameOf(account)} src={src} />
      {editor.invalidPicture && (
        <p className="ui-field-error own-profile-centred" role="alert" data-testid="invalid-picture">
          {t("profile.invalid-picture")}
        </p>
      )}
      <TextField
        label={t("profile.name")}
        value={draft.displayName}
        onChange={(displayName) => editor.edit({ displayName })}
        disabled={publishing}
        autoComplete="name"
        autoCapitalize="words"
        enterKeyHint="next"
        onSubmit={() => address.current?.focus()}
        data-testid="edit-name"
      />
      <div
        onBlur={(event) => {
          if (event.target === address.current) editor.checkAddress();
        }}
      >
        <TextField
          ref={address}
          label={t("profile.address")}
          placeholder="name@example.com"
          value={draft.nip05}
          onChange={(nip05) => editor.edit({ nip05 })}
          disabled={publishing}
          error={editor.addressError ? t("profile.invalid-address") : undefined}
          autoComplete="email"
          enterKeyHint="next"
          onSubmit={() => about.current?.focus()}
          data-testid="edit-address"
        />
      </div>
      <TextField
        ref={about}
        label={t("profile.about")}
        placeholder={t("profile.about-placeholder")}
        lines={[3, 6]}
        value={draft.about}
        onChange={(text) => editor.edit({ about: text })}
        disabled={publishing}
        autoCapitalize="sentences"
        autoCorrect
        data-testid="edit-about"
      />
      <PrivacyNote />
      <div className="own-profile-buttons">
        <Button
          type="submit"
          size="standard"
          loading={publishing}
          disabled={!publishing && editor.cannotSave}
          data-testid="save-profile"
        >
          {t("profile.done")}
        </Button>
        <Button
          size="standard"
          emphasis="secondary"
          disabled={publishing || uploading}
          data-testid="cancel-edit"
          onClick={editor.cancel}
        >
          {t("ui.cancel")}
        </Button>
      </div>
      <PhotoDialogs editor={editor} onRetrySave={save} />
    </form>
  );
}

function PhotoField({ account, editor, name, src }: ProfileProps & { name: string; src: string | null }) {
  const t = useT();
  return (
    <ProfilePhotoField
      name={name}
      photo={null}
      published={{ src, exists: editor.draft.picture !== "" }}
      publicKey={account.accountIdHex}
      size={88}
      busy={editor.uploading ? t("profile.uploading-photo") : editor.publishing && !editor.editing ? t("profile.publishing") : undefined}
      confirmsPublicUpload
      disabled={editor.publishing}
      camera={hasCamera()}
      tools={browserPhotos}
      onChange={editor.setPhoto}
    />
  );
}

/** What went wrong with the photo or the profile; Retry of a failed save is the form's own while it is edited. */
function PhotoDialogs({ editor, onRetrySave = editor.retryShown }: { editor: ProfileProps["editor"]; onRetrySave?: () => void }) {
  const t = useT();
  const { publishing } = editor;
  return (
    <>
      <p className="ui-visually-hidden" role="status">
        {publishing ? t("profile.publishing") : ""}
      </p>
      {editor.failure && (
        <ConfirmDialog
          title={t("profile.save-failed")}
          message={t(editor.failure === "tooLarge" ? "errors.too-large-other" : "profile.save-failed-message")}
          action={
            editor.failure === "tooLarge"
              ? undefined
              : { label: t("ui.retry"), disabled: editor.editing ? editor.cannotSave : editor.uploading }
          }
          cancelLabel={t("ui.close")}
          onConfirm={onRetrySave}
          onClose={editor.forgetFailure}
          data-testid="save-failure"
        />
      )}
      {editor.failedPhoto && (
        <ConfirmDialog
          title={t("onboarding.could-not-upload")}
          message={t("onboarding.failure-photo-upload")}
          action={{ label: t("ui.retry") }}
          onConfirm={editor.retryPhoto}
          onClose={editor.forgetPhoto}
          data-testid="upload-failure"
        />
      )}
    </>
  );
}
