// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileEditView.swift, ProfileEditForm.swift and
// Components/WNProfileFormSections.swift; the camera button on the shown profile after whitenoise-android's
// ui/profile/ProfileEditScreen.kt (ProfileHeroHeader, onEditPicture); the account's rows from
// Settings/SettingsView.swift. Layout: m-profile, as revised, and 5.1.t (edited in place, Save once something changed)
// The own profile among the settings, edited where it is shown.
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import type { AccountItem } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { profilePictureSrc } from "../../backend/people";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { backupText, useBackup } from "../settings/account/backup";
import { Button, ConfirmDialog, ErrorState, ListRow, LoadingState, TextField } from "../../ui";
import { useAccountExit } from "../settings/account/exit";
import { keysPageId, profilePageId } from "../settings/account/pageIds";
import { useChatScope } from "../chats/useChats";
import "../onboarding/onboarding.css";
import { PrivacyNote } from "../onboarding/PrivacyNote";
import { browserPhotos, hasCamera } from "../onboarding/photo";
import { ProfilePhotoField } from "../onboarding/ProfilePhotoField";
import { imageUrl } from "../onboarding/sanitize";
import { nameOf } from "../settings/account/rules";
import { useAccounts } from "../settings/account/useAccounts";
import "./profile.css";
import { AddSomeoneHereSheet } from "./AddSomeoneHere";
import { CodeAndLink } from "./ShareProfile";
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
  return (
    <>
      {editor.phase === "loading" ? (
        <LoadingState />
      ) : editor.phase === "failed" ? (
        <ErrorState title={t("profile.load-failed")} onRetry={editor.reload} />
      ) : (
        <EditableProfile account={account} editor={editor} />
      )}
      {/* The account's rows do not wait for its profile, so it can be signed out of when the profile cannot be read. */}
      <AccountRows account={account} />
    </>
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

/**
 * The revised m-profile (5.1.t): the fields are edited where they are shown, and Save appears once something changed,
 * in place of White Noise's Edit and Done. Each save makes the profile public again, so it is one deliberate tap.
 */
function EditableProfile({ account, editor }: ProfileProps) {
  const t = useT();
  const { draft, publishing, uploading, changed } = editor;
  const [sharing, setSharing] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const about = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const src = usePicture(draft.picture);
  const hadButtons = useRef(false);
  useEffect(() => {
    // Saved or cancelled: the button that had the focus went, so the page keeps it.
    if (hadButtons.current && !changed && page.current?.contains(document.activeElement) === false) {
      page.current.focus({ preventScroll: true });
    }
    hadButtons.current = changed;
  }, [changed]);
  const save = () => {
    if (editor.save()) address.current?.focus();
  };
  return (
    <div className="own-profile" data-testid="own-profile" ref={page} tabIndex={-1}>
      <form
        className="own-profile-form"
        aria-label={t("profile.own")}
        data-testid="profile-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {/* The design's camera button (m-profile): on an unchanged form the photo is published at once. */}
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
        {changed && (
          <div className="own-profile-buttons" data-testid="profile-changed">
            <Button
              type="submit"
              size="standard"
              loading={publishing}
              disabled={!publishing && editor.cannotSave}
              data-testid="save-profile"
            >
              {t("profile.save")}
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
        )}
      </form>
      <PhotoDialogs editor={editor} />
      {account.npub && <CodeAndLink npub={account.npub} onOpen={() => setSharing(true)} />}
      {sharing && <AddSomeoneHereSheet mode="profile" onClose={() => setSharing(false)} />}
    </div>
  );
}

/**
 * The revised m-profile: the profile's own rows under the code card, which White Noise has on its settings home
 * (SettingsView.swift: Profile Keys, Delete Profile, Sign Out).
 */
function AccountRows({ account }: { account: AccountItem }) {
  const t = useT();
  const { navigation } = useApp();
  const { exit, state: exiting } = useAccountExit();
  const { locale } = useLanguage();
  const backup = useBackup(account.accountIdHex);
  return (
    <div className="own-profile-rows" data-testid="profile-account-rows">
      <ListRow
        icon="key"
        label={t(account.localSigning ? "accountSettings.export-account-key" : "accountSettings.profile-key")}
        // Said only of a key this device holds: a signer app holds the other kind (#410: whether it was backed up).
        subtitle={account.localSigning ? backupText(backup, t, locale) : undefined}
        chevron
        data-testid="profile-key"
        onClick={() => navigation.select(keysPageId, profilePageId)}
      />
      <ListRow
        icon="arrow-up-right"
        label={t("accountSettings.sign-out")}
        disabled={exiting.busy}
        data-testid="sign-out"
        onClick={() => exit.ask("signOut", account)}
      />
      <ListRow
        icon="trash"
        danger
        label={t("accountSettings.delete-profile")}
        subtitle={t("accountSettings.delete-profile-hint")}
        disabled={exiting.busy}
        data-testid="delete-profile"
        onClick={() => exit.ask("deleteProfile", account)}
      />
    </div>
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
      busy={editor.uploading ? t("profile.uploading-photo") : editor.publishing && !editor.changed ? t("profile.publishing") : undefined}
      confirmsPublicUpload
      disabled={editor.publishing}
      camera={hasCamera()}
      tools={browserPhotos}
      onChange={editor.setPhoto}
    />
  );
}

/** What went wrong with the photo or the profile; Retry of a failed save is the form's own while it is changed. */
function PhotoDialogs({ editor }: { editor: ProfileProps["editor"] }) {
  const t = useT();
  const { publishing } = editor;
  return (
    <>
      <p className="ui-visually-hidden" role="status">
        {publishing ? t("profile.publishing") : editor.saved ? t("profile.saved") : ""}
      </p>
      {editor.failure && (
        <ConfirmDialog
          title={t("profile.save-failed")}
          message={t(editor.failure === "tooLarge" ? "errors.too-large-other" : "profile.save-failed-message")}
          action={
            editor.failure === "tooLarge"
              ? undefined
              : { label: t("ui.retry"), disabled: editor.changed ? editor.cannotSave : editor.uploading }
          }
          cancelLabel={t("ui.close")}
          onConfirm={editor.retry}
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
