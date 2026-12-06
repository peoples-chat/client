// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileEditViewModel.swift, ProfileEditView.swift
// (what it does) and ProfileEditDraftSnapshot.swift. The form is always open, as the revised m-profile (5.1.t) draws it:
// White Noise's snapshot taken at Edit is here what was published last, and Save appears once the form differs from it.
// The own profile and its editing, of one account: use it below a `key` of that account.
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import type { AccountItem, UserProfile } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLatest } from "../../ui";
import { displayName, imageUrl } from "../onboarding/sanitize";
import type { ProfilePhoto } from "../onboarding/service";
import {
  draftOf,
  emptyDraft,
  invalidField,
  isChanged,
  type ProfileDraft,
  publishedProfile,
  type SaveFailure,
  saveFailure,
} from "./rules";

/** Editing starts only from a profile that was read: what is published replaces all of it. */
export type EditorPhase = "loading" | "failed" | "ready";

export function useProfileEditor({ label, accountIdHex }: AccountItem) {
  const { commands } = useBackend();
  const { session } = useApp();
  const [phase, setPhase] = useState<EditorPhase>("loading");
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
  /** The profile as it was published last; the form is compared with it. */
  const [published, setPublished] = useState<ProfileDraft>(emptyDraft);
  const [publishing, setPublishing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [failedPhoto, setFailedPhoto] = useState<ProfilePhoto | null>(null);
  const [showsAddressError, setShowsAddressError] = useState(false);
  /** Said once a save went through, until the form changes again. */
  const [saved, setSaved] = useState(false);
  const shown = useRef(true);
  const running = useRef(false);
  const ticket = useRef(0);
  /** What a photo published at once published, to try again when that failed. */
  const retried = useRef<UserProfile | null>(null);
  /** The form as it is now, for an upload that ends after it changed. */
  const latest = useLatest({ draft, published });

  const load = useCallback(() => {
    ticket.current += 1;
    const own = ticket.current;
    setPhase("loading");
    unwrap(commands.personProfile(accountIdHex)).then(
      ({ profile }) => {
        if (own !== ticket.current) return;
        // None is an answer: it is the first one to be published.
        const loaded = profile ? draftOf(profile) : emptyDraft;
        setDraft(loaded);
        setPublished(loaded);
        // As White Noise checks the address when editing begins: here it begins at once.
        setShowsAddressError(invalidField(loaded) === "nip05");
        setPhase("ready");
      },
      () => {
        if (own === ticket.current) setPhase("failed");
      },
    );
  }, [commands, accountIdHex]);

  useEffect(() => {
    shown.current = true;
    load();
    return () => {
      shown.current = false;
      ticket.current += 1;
    };
  }, [load]);

  const changed = phase === "ready" && isChanged(draft, published);
  const invalid = invalidField(draft);
  const busy = publishing || uploading;
  const cannotSave = phase !== "ready" || busy || displayName(draft.displayName) === null || invalid === "picture";

  const edit = (change: Partial<ProfileDraft>) => {
    const next = { ...draft, ...change };
    setDraft(next);
    setSaved(false);
    // The error stays while the address is being repaired.
    if (invalidField(next) !== "nip05") setShowsAddressError(false);
  };

  const publish = (profile: UserProfile) => {
    running.current = true;
    setPublishing(true);
    setFailure(null);
    setSaved(false);
    unwrap(commands.publishUserProfile(label, profile))
      .then(
        (result) => {
          if (!shown.current) return;
          running.current = false;
          setPublishing(false);
          const now = draftOf(result);
          setDraft(now);
          setPublished(now);
          setSaved(true);
          retried.current = null;
          // The name is in other places as well.
          session.refreshAccounts().catch(() => {});
        },
        (error: unknown) => {
          if (shown.current) setFailure(saveFailure(error));
        },
      )
      .finally(() => {
        running.current = false;
        if (shown.current) setPublishing(false);
      });
  };

  /**
   * A photo changed on an unchanged form is published at once with the rest as it was, as White Noise does. What could
   * not be published so, such as a profile without a name or with a wrong address, stays in the form to be saved.
   */
  const publishPhoto = (picture: string) => {
    const { draft: now, published: before } = latest.current;
    if (isChanged(now, before)) {
      setDraft({ ...now, picture });
      setSaved(false);
      return;
    }
    const next = { ...before, picture };
    const profile = displayName(next.displayName) === null ? null : publishedProfile(next);
    if (!profile) {
      setDraft(next);
      setSaved(false);
      setShowsAddressError(invalidField(next) === "nip05");
      return;
    }
    retried.current = profile;
    publish(profile);
  };

  const upload = async (photo: ProfilePhoto) => {
    if (phase !== "ready" || busy || running.current) return;
    running.current = true;
    setFailedPhoto(null);
    setUploading(true);
    let picture: string | null = null;
    try {
      picture = imageUrl(await unwrap(commands.uploadProfileImage(label, photo.data, photo.mediaType)));
      if (picture === null) throw new Error("the server answered with an address that cannot be used");
    } catch {
      if (shown.current) setFailedPhoto(photo);
    } finally {
      running.current = false;
      if (shown.current) setUploading(false);
    }
    if (picture !== null && shown.current) publishPhoto(picture);
  };

  /** Answers whether there is an address to repair first. */
  const save = (): boolean => {
    if (!changed || cannotSave || running.current) return false;
    const profile = publishedProfile(draft);
    if (!profile) {
      setShowsAddressError(true);
      return true;
    }
    publish(profile);
    return false;
  };

  return {
    phase,
    draft,
    /** The form differs from what is published: Save and Cancel are offered. */
    changed,
    publishing,
    uploading,
    saved,
    failure,
    failedPhoto,
    cannotSave,
    invalidPicture: invalid === "picture",
    addressError: showsAddressError && invalid === "nip05",

    reload: load,
    edit,
    /** Back to what is published, as White Noise's Cancel restores its snapshot. */
    cancel() {
      if (!changed || busy) return;
      setDraft(published);
      setFailure(null);
      setFailedPhoto(null);
      setShowsAddressError(invalidField(published) === "nip05");
    },
    checkAddress: () => setShowsAddressError(invalid === "nip05"),

    save,
    /** Retry of a failed save: the form's own while it is changed, else the photo published at once. */
    retry() {
      if (changed) save();
      else if (retried.current && !busy && !running.current) publish(retried.current);
    },
    forgetFailure: () => setFailure(null),

    /** Into the form while it is changed; on an unchanged one, published at once. */
    setPhoto(photo: ProfilePhoto | null) {
      if (photo) void upload(photo);
      else if (phase === "ready" && !busy && !running.current) publishPhoto("");
    },
    retryPhoto: () => void (failedPhoto && upload(failedPhoto)),
    forgetPhoto: () => setFailedPhoto(null),
  };
}
