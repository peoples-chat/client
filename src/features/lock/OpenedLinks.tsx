// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android's ui/InboundLinkEffect.kt and ui/ChatLinkRoute.kt, and
// whitenoise-ios/whitenoise-ios/Core/AppState+Routing.swift (handle(url:))
// Opens what the system brought a link to. It waits until somebody is signed in and the app is unlocked.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useApp, useSession } from "../../app/context";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { t as translate, useT, userFacingError } from "../../i18n";
import { ListRow, Sheet, toasts } from "../../ui";
import { useOpenPerson } from "../people/joinInvite";
import { appLockOf } from "./appLock";
import { chatDestination, parseLink } from "./links";

interface Choice {
  groupIdHex: string;
  accountRefs: string[];
}

export function OpenedLinks() {
  const backend = useBackend();
  const { navigation, presentChat } = useApp();
  const { phase, activeAccountRef } = useSession();
  const lock = appLockOf(backend);
  const locked = useSyncExternalStore(lock.subscribe, () => lock.state().locked);
  const [link, setLink] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);

  const take = useCallback(() => {
    backend.commands.takeOpenedLink().then(
      (opened) => {
        // A newer link replaces what an older one still asks.
        if (opened === null) return;
        setLink(opened);
        setChoice(null);
      },
      () => {},
    );
  }, [backend]);
  useEffect(take, [take]);
  useBackendEvent("linkOpened", take);

  // A link with an invite starts the chat and opens it (docs/invite-protocol.md, section 5).
  const person = useOpenPerson(navigation.presentProfile);
  const ready = link !== null && phase.kind === "ready" && !locked && person.ready;
  const openPerson = person.open;
  useEffect(() => {
    if (!ready || link === null) return;
    const parsed = parseLink(link);
    if (parsed?.kind === "profile") void openPerson(parsed);
    if (parsed === null) toasts.error({ title: translate("lock.link-unsupported") });
    if (parsed?.kind === "malformedChat") toasts.error({ title: translate("lock.chat-link-invalid") });
    if (parsed?.kind !== "chat") {
      setLink(null);
      return;
    }
    const { groupIdHex } = parsed;
    // A newer link, the lock or another account ends this read: a late answer does not act on them.
    let current = true;
    unwrap(backend.commands.accountsHoldingChat(groupIdHex)).then(
      (holders) => {
        if (!current) return;
        setLink(null);
        const destination = chatDestination(holders, activeAccountRef);
        if (destination.kind === "open") presentChat({ groupIdHex, accountRef: destination.accountRef });
        else if (destination.kind === "choose") setChoice({ groupIdHex, accountRefs: destination.accountRefs });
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
  }, [ready, link, backend, openPerson, presentChat, activeAccountRef]);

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
