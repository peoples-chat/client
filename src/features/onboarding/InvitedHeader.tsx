// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invite links. UI spec P0 card 9 (board 7.2.2), drawn as the design's m-invited-start: the inviter's
// photo and name above the sign-up of somebody who opened their invite link before having a profile. The profile is read
// as whitenoise-ios/whitenoise-ios/Profile/ProfileViewModel.swift resolves one: what this device knows, then the relays.
import { useEffect, useState } from "react";
import { useBackend } from "../../backend/context";
import { welcomePictureSrc } from "../../backend/people";
import { useT } from "../../i18n";
import { Avatar } from "../../ui";
import { firstName } from "../calls/people";
import { publicKeyOf } from "../conversation/messages/bech32";
import { profileName, usableName } from "../people/identity";

export interface Inviter {
  /** Null until a name is known. */
  name: string | null;
  pictureUrl: string | null;
}

/**
 * Who invited: what this device knows, then what the relays do. Before there is an account the runtime's relays are
 * asked (`refreshProfile` without an active account), and the picture comes without a scope (`welcomePictureSrc`).
 */
export function useInviter(npub: string): Inviter {
  const { commands } = useBackend();
  const [inviter, setInviter] = useState<{ npub: string; known: Inviter } | null>(null);
  useEffect(() => {
    let current = true;
    const take = (answer: Awaited<ReturnType<typeof commands.personProfile>>) => {
      if (!current || answer.status !== "ok") return;
      const { profile, displayName, pictureUrl } = answer.data;
      const name = profileName(profile) ?? usableName(displayName);
      // A fetch that found nothing does not take away what was known.
      setInviter((before) => {
        const known = before?.npub === npub ? before.known : { name: null, pictureUrl: null };
        return { npub, known: { name: name ?? known.name, pictureUrl: pictureUrl ?? known.pictureUrl } };
      });
    };
    void commands
      .personProfile(npub)
      .then(take, () => {})
      .then(() => commands.refreshProfile(npub))
      .then((answer) => answer && take(answer), () => {});
    return () => {
      current = false;
    };
  }, [commands, npub]);
  return inviter?.npub === npub ? inviter.known : { name: null, pictureUrl: null };
}

export function InvitedHeader({ npub }: { npub: string }) {
  const t = useT();
  const backend = useBackend();
  const { name, pictureUrl } = useInviter(npub);
  const shown = name ?? t("invites.someone");
  return (
    <div className="invited-header" data-testid="invited-header">
      <Avatar
        name={shown}
        publicKey={publicKeyOf(npub) ?? undefined}
        size={84}
        src={welcomePictureSrc(backend, pictureUrl)}
      />
      <h1 data-testid="invited-title">{t("onboarding.invited-title", { name: shown })}</h1>
      <p className="invited-text">{t("onboarding.invited-text", { name: firstName(shown) ?? shown })}</p>
    </div>
  );
}
