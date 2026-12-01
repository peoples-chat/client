// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileEditViewModel.swift, ProfileEditView.swift
// (what it does) and ProfileEditDraftSnapshot.swift
// The own profile and its editing, of one account: use it below a `key` of that account.
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import type { AccountItem } from "../../backend/backend";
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

  const upload = async (photo: ProfilePhoto) => {
    if (!editing || busy || running.current) return;
    running.current = true;
    setFailedPhoto(null);
    setUploading(true);
    try {
      const picture = imageUrl(await unwrap(commands.uploadProfileImage(label, photo.data, photo.mediaType)));
      if (picture === null) throw new Error("the server answered with an address that cannot be used");
      if (shown.current) setDraft((current) => ({ ...current, picture }));
    } catch {
      if (shown.current) setFailedPhoto(photo);
    } finally {
      running.current = false;
      if (shown.current) setUploading(false);
    }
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

    /** Answers whether there is an address to repair first. */
    save(): boolean {
      if (!editing || cannotSave || running.current) return false;
      const profile = publishedProfile(draft);
      if (!profile) {
        setShowsAddressError(true);
        return true;
      }
      running.current = true;
      setPublishing(true);
      setFailure(null);
      unwrap(commands.publishUserProfile(label, profile))
        .then(
          (published) => {
            if (!shown.current) return;
            setDraft(draftOf(published));
            setBefore(null);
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
      return false;
    },
    forgetFailure: () => setFailure(null),

    setPhoto(photo: ProfilePhoto | null) {
      if (photo) void upload(photo);
      else edit({ picture: "" });
    },
    retryPhoto: () => void (failedPhoto && upload(failedPhoto)),
    forgetPhoto: () => setFailedPhoto(null),
  };
}
