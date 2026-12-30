// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android's ui/InboundLinkEffect.kt and ui/ChatLinkRoute.kt, and
// whitenoise-ios/whitenoise-ios/Core/AppState+Routing.swift (handle(url:)). One-time invite links are ours (UI spec P0,
// card 9; docs/invite-protocol.md): White Noise has none.
// Opens what the system brought a link to. It waits until somebody is signed in and the app is unlocked. An invite link
// opened before there is a profile goes into the sign-up, whose welcome is the inviter's; it opens the chat once there is
// one.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useActiveScopeId, useApp, useSession } from "../../app/context";
import type { ResolvedLink } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { t as translate, useT, userFacingError } from "../../i18n";
import { ListRow, Sheet, toasts } from "../../ui";
import { isOwnInvite, joinByInvite } from "../invites/invited";
import { useOptionalSignUp } from "../onboarding/context";
import { appLockOf } from "./appLock";
import { type Invite, inviteOf } from "./links";

interface Choice {
  groupIdHex: string;
  accountRefs: string[];
}

export function OpenedLinks() {
  const backend = useBackend();
  const { navigation, presentChat } = useApp();
  const { phase, activeAccountRef, accounts } = useSession();
  const signUp = useOptionalSignUp();
  const scopeId = useActiveScopeId();
  const lock = appLockOf(backend);
  const locked = useSyncExternalStore(lock.subscribe, () => lock.state().locked);
  // What the core read of the link: the page reads none.
  const [link, setLink] = useState<ResolvedLink | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);

  const active = accounts.find(({ accountRef }) => accountRef === activeAccountRef) ?? null;
  /** The account's scope is open: the chat can be started in it. */
  const joinable = phase.kind === "ready" && !locked && scopeId !== null && active !== null;
  const join = useCallback(
    (invite: Invite) => {
      if (scopeId === null || active === null) return;
      // Only the active profile's own invite: another profile of this device can be joined, as a scanned code can (#392).
      if (isOwnInvite(invite, [active.accountIdHex])) {
        navigation.presentProfile(invite.npub);
        return;
      }
      const { accountRef, accountIdHex } = active;
      joinByInvite(backend.commands, { scopeId, accountIdHex }, invite).then(
        (groupIdHex) => presentChat({ groupIdHex, accountRef }),
        (error: unknown) => {
          // The profile has Message, to try again.
          toasts.error({ title: userFacingError(error) });
          navigation.presentProfile(invite.npub);
        },
      );
    },
    [backend, scopeId, active, navigation, presentChat],
  );

  // Before there is a profile, the sign-up keeps it, over a restart too.
  const signingUp = phase.kind === "onboarding";
  useEffect(() => {
    const invite = inviteOf(link);
    if (!signingUp || !signUp || invite === null) return;
    signUp.holdInvite(invite);
    setLink(null);
  }, [signingUp, signUp, link]);

  // The profile is there, made by the sign-up or signed in to instead: the invite's chat opens.
  useEffect(() => {
    if (!joinable || !signUp || link !== null) return;
    const invite = signUp.invite();
    if (invite === null) return;
    signUp.dropInvite();
    join(invite);
  }, [joinable, signUp, link, join]);

  const taken = useRef(0);
  const take = useCallback(() => {
    const { takeOpenedLink, resolveLink } = backend.commands;
    takeOpenedLink()
      .then((opened) => {
        if (opened === null) return;
        taken.current += 1;
        const own = taken.current;
        return resolveLink(opened).then((resolved) => {
          // A newer link replaces what an older one still asks.
          if (own !== taken.current) return;
          setLink(resolved);
          setChoice(null);
        });
      })
      .catch(() => {});
  }, [backend]);
  useEffect(take, [take]);
  useBackendEvent("linkOpened", take);

  const ready = link !== null && phase.kind === "ready" && !locked;
  useEffect(() => {
    if (!ready || link === null) return;
    const invite = inviteOf(link);
    if (invite !== null) {
      // It waits for the account's scope.
      if (!joinable) return;
      setLink(null);
      join(invite);
      return;
    }
    if (link.type === "profile") navigation.presentProfile(link.npub);
    if (link.type === "unsupported") toasts.error({ title: translate("lock.link-unsupported") });
    if (link.type === "malformedChat") toasts.error({ title: translate("lock.chat-link-invalid") });
    if (link.type !== "chat") {
      setLink(null);
      return;
    }
    const { groupIdHex } = link;
    // A newer link, the lock or another account ends this read: a late answer does not act on them.
    let current = true;
    unwrap(backend.commands.chatLinkDestination(groupIdHex, activeAccountRef)).then(
      (destination) => {
        if (!current) return;
        setLink(null);
        if (destination.type === "open") presentChat({ groupIdHex, accountRef: destination.accountRef });
        else if (destination.type === "choose") setChoice({ groupIdHex, accountRefs: destination.accountRefs });
        else toasts.error({ title: translate("lock.chat-link-not-found") });
      },
      (error: unknown) => {
        if (!current) return;
        setLink(null);
        toasts.error({ title: userFacingError(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [ready, link, backend, navigation, presentChat, activeAccountRef, joinable, join]);

  if (!choice) return null;
  return (
    <AccountChooser
      choice={choice}
      onClose={() => setChoice(null)}
      onChoose={(accountRef) => {
        setChoice(null);
        presentChat({ groupIdHex: choice.groupIdHex, accountRef });
      }}
    />
  );
}

function AccountChooser({
  choice,
  onChoose,
  onClose,
}: {
  choice: Choice;
  onChoose: (accountRef: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const { accounts } = useSession();
  const shown = accounts.filter(({ accountRef, signedOut }) => !signedOut && choice.accountRefs.includes(accountRef));
  return (
    <Sheet title={t("lock.choose-profile")} onClose={onClose} data-testid="link-accounts">
      {shown.map(({ accountRef, displayName }) => (
        <ListRow
          key={accountRef}
          icon="user"
          label={displayName || t("accountSettings.unnamed")}
          chevron
          data-testid={`link-account-${accountRef}`}
          onClick={() => onChoose(accountRef)}
        />
      ))}
    </Sheet>
  );
}
