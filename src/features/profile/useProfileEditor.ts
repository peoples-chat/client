// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileEditViewModel.swift, ProfileEditView.swift
// (what it does) and ProfileEditDraftSnapshot.swift. The form is always open, as the revised m-profile (5.1.t) draws it:
// White Noise's snapshot taken at Edit is here what was published last, and Save appears once the form differs from it.
// The own profile and its editing, of one account: use it below a `key` of that account.
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import type { AccountItem, ProfileCheck, ProfileDraft, UserProfile } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLatest } from "../../ui";
import type { ProfilePhoto } from "../onboarding/service";
import { emptyDraft, isChanged, type SaveFailure, saveFailure } from "./rules";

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
  /** The next check of the form says whether the address is wrong, as when editing begins. */
  const revealAddress = useRef(false);

  const load = useCallback(() => {
    ticket.current += 1;
    const own = ticket.current;
    setPhase("loading");
    unwrap(commands.personProfile(accountIdHex))
      // None is an answer: it is the first one to be published.
      .then(({ profile }) => commands.profileDraft(profile))
      .then(
        (loaded) => {
          if (own !== ticket.current) return;
          setDraft(loaded);
          setPublished(loaded);
          // As White Noise checks the address when editing begins: here it begins at once.
          revealAddress.current = true;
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
  const { current: check, shown: shownCheck } = useProfileCheck(draft);
  const invalid = shownCheck?.invalid ?? null;
  const busy = publishing || uploading;
  // Until the core has checked the form as it is, it cannot be saved.
  const cannotSave = phase !== "ready" || busy || check === null || !check.named || check.invalid === "picture";
  useEffect(() => {
    if (check === null) return;
    if (revealAddress.current) setShowsAddressError(check.invalid === "nip05");
    // The error stays while the address is being repaired.
    else if (check.invalid !== "nip05") setShowsAddressError(false);
    revealAddress.current = false;
  }, [check]);

  const edit = (change: Partial<ProfileDraft>) => {
    const next = { ...draft, ...change };
    setDraft(next);
    setSaved(false);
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
          void commands.profileDraft(result).then((now) => {
            if (!shown.current) return;
            setDraft(now);
            setPublished(now);
          });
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
  const publishPhoto = async (picture: string) => {
    const { draft: now, published: before } = latest.current;
    if (isChanged(now, before)) {
      setDraft({ ...now, picture });
      setSaved(false);
      return;
    }
    const next = { ...before, picture };
    const { profile } = await commands.checkProfile(next);
    if (!shown.current) return;
    if (!profile) {
      setDraft(next);
      setSaved(false);
      revealAddress.current = true;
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
      // The core refuses an address the picture cannot be shown from.
      picture = await unwrap(commands.uploadProfileImage(label, photo.data, photo.mediaType));
    } catch {
      if (shown.current) setFailedPhoto(photo);
    } finally {
      running.current = false;
      if (shown.current) setUploading(false);
    }
    if (picture !== null && shown.current) await publishPhoto(picture);
  };

  /** Answers whether there is an address to repair first. */
  const save = (): boolean => {
    if (!changed || cannotSave || running.current) return false;
    const profile = check?.profile ?? null;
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
    /** The address the picture is shown from, as it would be published. */
    picture: shownCheck?.picture ?? null,
    addressError: showsAddressError && invalid === "nip05",

    reload: load,
    edit,
    /** Back to what is published, as White Noise's Cancel restores its snapshot. */
    cancel() {
      if (!changed || busy) return;
      setDraft(published);
      setFailure(null);
      setFailedPhoto(null);
      revealAddress.current = true;
    },
    checkAddress() {
      // Said once the core checked the form as it is.
      if (check === null) revealAddress.current = true;
      else setShowsAddressError(check.invalid === "nip05");
    },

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
      else if (phase === "ready" && !busy && !running.current) void publishPhoto("");
    },
    retryPhoto: () => void (failedPhoto && upload(failedPhoto)),
    forgetPhoto: () => setFailedPhoto(null),
  };
}

/** What the core makes of the form as it is (`checkProfile`), and the last answer while the next is on its way. */
function useProfileCheck(draft: ProfileDraft): { current: ProfileCheck | null; shown: ProfileCheck | null } {
  const { commands } = useBackend();
  const key = JSON.stringify(draft);
  const [answer, setAnswer] = useState<{ key: string; check: ProfileCheck } | null>(null);
  useEffect(() => {
    let current = true;
    commands.checkProfile(JSON.parse(key) as ProfileDraft).then(
      (check) => {
        if (current) setAnswer({ key, check });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands, key]);
  return { current: answer?.key === key ? answer.check : null, shown: answer?.check ?? null };
}
