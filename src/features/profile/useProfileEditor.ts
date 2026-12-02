// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileEditViewModel.swift, ProfileEditView.swift
// (what it does) and ProfileEditDraftSnapshot.swift
// The own profile and its editing, of one account: use it below a `key` of that account.
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import type { AccountItem, UserProfile } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { displayName, imageUrl } from "../onboarding/sanitize";
import type { ProfilePhoto } from "../onboarding/service";
import { draftOf, emptyDraft, invalidField, type ProfileDraft, publishedProfile, type SaveFailure, saveFailure } from "./rules";

/** Editing starts only from a profile that was read: what is published replaces all of it. */
export type EditorPhase = "loading" | "failed" | "ready";

export function useProfileEditor({ label, accountIdHex }: AccountItem) {
  const { commands } = useBackend();
  const { session } = useApp();
  const [phase, setPhase] = useState<EditorPhase>("loading");
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
  /** The profile as it was when editing began; `null` while it is only shown. */
  const [before, setBefore] = useState<ProfileDraft | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [failedPhoto, setFailedPhoto] = useState<ProfilePhoto | null>(null);
  const [showsAddressError, setShowsAddressError] = useState(false);
  const shown = useRef(true);
  const running = useRef(false);
  const ticket = useRef(0);
  /** What the shown profile published last, to try again when that failed. */
  const retried = useRef<UserProfile | null>(null);

  const load = useCallback(() => {
    ticket.current += 1;
    const own = ticket.current;
    setPhase("loading");
    unwrap(commands.personProfile(accountIdHex)).then(
      ({ profile }) => {
        if (own !== ticket.current) return;
        // None is an answer: it is the first one to be published.
        setDraft(profile ? draftOf(profile) : emptyDraft);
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

  const editing = before !== null;
  const invalid = invalidField(draft);
  const busy = publishing || uploading;
  const cannotSave = phase !== "ready" || busy || displayName(draft.displayName) === null || invalid === "picture";

  const edit = (change: Partial<ProfileDraft>) => {
    const next = { ...draft, ...change };
    setDraft(next);
    // The error stays while the address is being repaired.
    if (invalidField(next) !== "nip05") setShowsAddressError(false);
  };

  /** While the profile is only shown, `draft` stays what was published until this is. */
  const publish = (profile: UserProfile) => {
    running.current = true;
    setPublishing(true);
    setFailure(null);
    unwrap(commands.publishUserProfile(label, profile))
      .then(
        (published) => {
          if (!shown.current) return;
          // Done with the form leaving, so the Edit button it focuses is not disabled any more.
          running.current = false;
          setPublishing(false);
          setDraft(draftOf(published));
          setBefore(null);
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
   * A photo changed on the shown profile is published at once with the rest as it was. What could not be published so,
   * such as a profile without a name or with a wrong address, opens the form with the change in it.
   */
  const publishShown = (next: ProfileDraft) => {
    const profile = displayName(next.displayName) === null ? null : publishedProfile(next);
    if (!profile) {
      setBefore(draft);
      setDraft(next);
      setShowsAddressError(invalidField(next) === "nip05");
      return;
    }
    retried.current = profile;
    publish(profile);
  };

  const upload = async (photo: ProfilePhoto) => {
    if (phase !== "ready" || busy || running.current) return;
    const into = editing ? "draft" : "published";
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
    if (picture === null || !shown.current) return;
    const uploaded = picture;
    if (into === "draft") setDraft((current) => ({ ...current, picture: uploaded }));
    else publishShown({ ...draft, picture: uploaded });
  };

  /** Answers whether there is an address to repair first. */
  const save = (): boolean => {
    if (!editing || cannotSave || running.current) return false;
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
    editing,
    publishing,
    uploading,
    failure,
    failedPhoto,
    cannotSave,
    invalidPicture: invalid === "picture",
    addressError: showsAddressError && invalid === "nip05",

    reload: load,
    edit,
    begin() {
      if (phase !== "ready") return;
      setBefore(draft);
      setShowsAddressError(invalid === "nip05");
    },
    cancel() {
      if (!before || busy) return;
      setDraft(before);
      setBefore(null);
      setFailure(null);
      setFailedPhoto(null);
      setShowsAddressError(false);
    },
    checkAddress: () => setShowsAddressError(invalid === "nip05"),

    save,
    /** The photo that was changed on the shown profile, published again. */
    retryShown() {
      if (!editing && retried.current && !busy && !running.current) publish(retried.current);
    },
    forgetFailure: () => setFailure(null),

    /** While editing, into the form; on the shown profile, published at once. */
    setPhoto(photo: ProfilePhoto | null) {
      if (photo) void upload(photo);
      else if (editing) edit({ picture: "" });
      else if (phase === "ready" && !busy && !running.current) publishShown({ ...draft, picture: "" });
    },
    retryPhoto: () => void (failedPhoto && upload(failedPhoto)),
    forgetPhoto: () => setFailedPhoto(null),
  };
}
