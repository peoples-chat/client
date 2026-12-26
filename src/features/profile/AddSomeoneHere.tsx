// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ShareAndConnectView.swift (Share and Connect in one
// screen) and Components/WNQRCodeCard.swift. The invite link and its renewal are ours (docs/invite-protocol.md). Layout:
// the card of m-profile, the buttons of m-invite-share, and the segments of the design's other screens
// "Add someone who is here": the own code, and the scanner beside it. Opened to add somebody, the code holds a one-time
// invite link, so that one scan puts both in a chat; as "Your code", it holds the profile link, which is kept and passed on.
import { type ComponentType, useState } from "react";
import { useSession } from "../../app/context";
import type { AccountItem } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { profilePictureSrc } from "../../backend/people";
import { useT, userFacingError } from "../../i18n";
import { Button, classes, ErrorState, Icon, LoadingState, Segments, Sheet } from "../../ui";
import { useChatScope } from "../chats/useChats";
import { usePhoneSystem } from "../lock/phoneSystem";
import { ProfileScanner, useLeaveOnChat } from "../lock/scanner/Scanner";
import { profileNpub } from "../conversation/messages/bech32";
import { NewChatButton, type NewChatSheetProps } from "../people/NewChat";
import { usableName } from "../people/identity";
import { nameOf } from "../settings/account/rules";
import { useAccounts } from "../settings/account/useAccounts";
import { useShareText } from "../share/useShareText";
import { Identity } from "./Identity";
import "./profile.css";
import { Letter } from "./Letter";
import { profileAddress } from "./rules";
import { CodeToShow, QrCode } from "./ShareProfile";
import { useInviteDialog } from "./InviteDialog";
import { inviteText, shareInviteText } from "./share";
import { useHereInvite } from "./useHereInvite";
import { useInvites } from "./useInvites";
import { useProfile } from "./useProfile";

/** `invite`: from sign-up, New chat and the chat list. `profile`: "Your code", on the profile and in settings. */
export type HereMode = "invite" | "profile";
export type HereTab = "code" | "scan";

/**
 * `onLeft`: what was scanned led to a chat; by default the screen closes. `opensOn`: the tab it opens on ("Scan their
 * code", #401); a computer has only the code.
 */
export function AddSomeoneHereSheet({
  mode,
  onClose,
  onLeft = onClose,
  opensOn = "code",
}: {
  mode: HereMode;
  onClose: () => void;
  onLeft?: () => void;
  opensOn?: HereTab;
}) {
  const t = useT();
  const { state, reload } = useAccounts();
  // A computer has no camera to scan with: it shows its code to one.
  const scans = usePhoneSystem() !== null;
  const [tab, setTab] = useState<HereTab>(scans ? opensOn : "code");
  return (
    <Sheet page title={t(mode === "invite" ? "profile.add-here" : "profile.my-code")} onClose={onClose} data-testid="add-here">
      <div className="profile add-here">
        {scans && (
          <div className="add-here-tabs">
            <Segments
              label={t("profile.add-here")}
              value={tab}
              options={[
                { value: "code", label: t("profile.my-code"), testId: "add-here-my-code" },
                { value: "scan", label: t("profile.scan-tab"), testId: "add-here-scan" },
              ]}
              onChange={setTab}
            />
          </div>
        )}
        {tab === "scan" ? (
          <ScanTab onLeft={onLeft} />
        ) : (
          <>
            {state.status === "loading" && <LoadingState />}
            {state.status === "failed" && (
              <ErrorState title={t("profile.load-failed")} message={userFacingError(state.error)} onRetry={reload} />
            )}
            {state.status === "ready" && state.active && (
              <MyCode key={state.active.label} account={state.active} mode={mode} />
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

/** What was scanned led to a chat: the screen is not to stay over it. */
function ScanTab({ onLeft }: { onLeft: () => void }) {
  useLeaveOnChat(onLeft);
  return (
    <div className="add-here-scan" data-testid="add-here-scanner">
      <ProfileScanner />
    </div>
  );
}

function MyCode({ account, mode }: { account: AccountItem; mode: HereMode }) {
  const backend = useBackend();
  const scope = useChatScope();
  // The picture and the address come when they are there; the code does not wait for them.
  const { state } = useProfile(account.accountIdHex);
  const person = state.status === "ready" ? state.data : null;
  const scopeId = scope.state.status === "ready" ? (scope.state.data?.scopeId ?? null) : null;
  const name = usableName(person?.profile?.displayName, person?.profile?.name) ?? nameOf(account);
  const { npub } = account;
  return (
    <>
      <Identity
        name={name}
        publicKey={account.accountIdHex}
        npub={mode === "profile" ? npub : null}
        avatarSize={72}
        named={false}
        src={scopeId === null ? null : profilePictureSrc(backend, scopeId, person?.pictureUrl ?? null)}
        address={profileAddress(person?.profile?.nip05)}
      />
      {/* Without a key there is nothing to show or to share. */}
      {npub && mode === "profile" && <CodeToShow npub={npub} name={name} />}
      {npub && mode === "invite" && scopeId !== null && (
        <InviteCode key={scopeId} name={name} scopeId={scopeId} accountIdHex={account.accountIdHex} />
      )}
      {npub && mode === "invite" && scope.state.status === "loading" && <LoadingState />}
    </>
  );
}

/** New chat with its rows that lead to "Add someone who is here" and the own link. `Flow` is as of `NewChatButton`. */
export function NewChatWithSharing({ Flow }: { Flow?: ComponentType<NewChatSheetProps> }) {
  const { accounts, activeAccountRef } = useSession();
  const [adding, setAdding] = useState<HereTab | null>(null);
  const own = accounts.find(({ accountRef }) => accountRef === activeAccountRef)?.accountIdHex;
  const npub = own ? profileNpub(own) : null;
  // New chat is closed by being another one.
  const [visit, setVisit] = useState(0);
  const invites = useInvites();
  const inviting = useInviteDialog();
  // The other rows make a new one-time invite each time (#393): to the share sheet on a phone; on a computer copied, and
  // shown with its code.
  const sharing = npub
    ? {
        addHere: () => setAdding("code"),
        scan: () => setAdding("scan"),
        shareLink: () => void invites.share(null),
        copyLink: () => inviting.open(true),
      }
    : {};
  return (
    <>
      <NewChatButton key={visit} Flow={Flow} actions={sharing} />
      {inviting.dialog}
      {adding && (
        <AddSomeoneHereSheet
          mode="invite"
          opensOn={adding}
          onClose={() => setAdding(null)}
          onLeft={() => {
            setAdding(null);
            setVisit((count) => count + 1);
          }}
        />
      )}
    </>
  );
}

/** The code with a one-time invite link, "Turn off link" under it, and the link to share instead. */
function InviteCode({ name, scopeId, accountIdHex }: { name: string; scopeId: string; accountIdHex: string }) {
  const t = useT();
  const native = useShareText();
  const { state, turnOff, renew } = useHereInvite(scopeId, accountIdHex);
  const [turningOff, setTurningOff] = useState(false);
  const off = async () => {
    setTurningOff(true);
    await turnOff();
    setTurningOff(false);
  };
  return (
    <div className="own-code" data-testid="invite-code" data-state={state.kind}>
      <div className={classes("own-code-tile", state.kind !== "ready" && "own-code-tile-empty")}>
        {state.kind === "ready" && (
          <Letter name={name}>
            <QrCode text={state.invite.link} label={t("profile.invite-code")} />
          </Letter>
        )}
        {state.kind === "loading" && (
          <div className="own-code-unavailable">
            <LoadingState />
          </div>
        )}
        {state.kind === "off" && (
          <div className="own-code-unavailable" data-testid="invite-off">
            <Icon name="qr-code" size={56} />
            <p>
              <b>{t("profile.link-off")}</b>
            </p>
            <p>{t("profile.link-off-hint")}</p>
          </div>
        )}
        {state.kind === "failed" && (
          <div className="own-code-unavailable" data-testid="invite-failed">
            <Icon name="qr-code" size={56} />
            <p>
              <b>{t("profile.invite-link-failed")}</b>
            </p>
            <p>{userFacingError(state.error)}</p>
          </div>
        )}
      </div>
      {(state.kind === "off" || state.kind === "failed") && (
        <Button size="compact" emphasis="secondary" data-testid="new-invite-code" onClick={renew}>
          {t("profile.new-code")}
        </Button>
      )}
      {state.kind === "ready" && (
        <div className="own-code-buttons">
          <Button
            data-testid="share-invite-link"
            onClick={() => void shareInviteText(inviteText(state.invite.link), native)}
          >
            {t(native ? "people.share-link" : "people.copy-link")}
          </Button>
        </div>
      )}
      {state.kind === "ready" && (
        <Button emphasis="text" size="compact" loading={turningOff} data-testid="turn-off-link" onClick={() => void off()}>
          {t("profile.turn-off-link")}
        </Button>
      )}
    </div>
  );
}
