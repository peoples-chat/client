// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ShareAndConnectView.swift (the Share side) and
// Components/WNQRCodeCard.swift. Layout: the card of m-profile, and the buttons of m-invite-share
// The own code and link.
import { type ComponentType, useState } from "react";
import { useSession } from "../../app/context";
import type { AccountItem } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { profilePictureSrc } from "../../backend/people";
import { useT, userFacingError } from "../../i18n";
import { Button, ConfirmDialog, ErrorState, Icon, LoadingState, Sheet } from "../../ui";
import { useChatScope } from "../chats/useChats";
import { profileNpub } from "../conversation/messages/bech32";
import { ScanButton, useScanner } from "../lock/scanner/Scanner";
import { NewChatButton, type NewChatSheetProps } from "../people/NewChat";
import { usableName } from "../people/identity";
import { nameOf } from "../settings/account/rules";
import { useAccounts } from "../settings/account/useAccounts";
import { useShareText } from "../share/useShareText";
import { Identity } from "./Identity";
import "./profile.css";
import { qrPath } from "./qrCode";
import { profileAddress, profileLink } from "./rules";
import { copyProfileLink, shareProfileLink, shareProfilePicture } from "./share";
import { useProfile } from "./useProfile";

/** Black on white in both themes, so that every camera reads it. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const code = qrPath(text);
  if (!code) return null;
  return (
    <svg
      role="img"
      aria-label={label}
      className="qr-code"
      viewBox={`0 0 ${code.size} ${code.size}`}
      shapeRendering="crispEdges"
      data-testid="qr-code"
    >
      <rect width={code.size} height={code.size} fill="#ffffff" />
      <path d={code.path} fill="#000000" />
    </svg>
  );
}

/** Of m-profile: a small code, which opens the large one, and the link. */
export function CodeAndLink({ npub, onOpen }: { npub: string; onOpen: () => void }) {
  const t = useT();
  const native = useShareText();
  return (
    <section className="code-and-link" aria-label={t("profile.code-and-link")} data-testid="code-and-link">
      <button
        type="button"
        className="code-and-link-code"
        aria-label={t("profile.show-code")}
        aria-haspopup="dialog"
        data-testid="show-code"
        onClick={onOpen}
      >
        <QrCode text={profileLink(npub)} label="" />
      </button>
      <div className="code-and-link-text">
        <h3>{t("profile.code-and-link")}</h3>
        <p>{t("profile.code-and-link-hint")}</p>
        <div className="code-and-link-buttons">
          <Button size="compact" data-testid="share-link" onClick={() => void shareProfileLink(npub, native)}>
            {t("profile.share")}
          </Button>
          <Button size="compact" emphasis="secondary" data-testid="copy-link" onClick={() => void copyProfileLink(npub)}>
            {t("ui.copy")}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function ShareProfileSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { state, reload } = useAccounts();
  return (
    <Sheet title={t("profile.share-profile")} onClose={onClose} data-testid="share-profile">
      <div className="profile">
        {state.status === "loading" && <LoadingState />}
        {state.status === "failed" && (
          <ErrorState title={t("profile.load-failed")} message={userFacingError(state.error)} onRetry={reload} />
        )}
        {state.status === "ready" && state.active && <OwnCode key={state.active.label} account={state.active} onClose={onClose} />}
      </div>
    </Sheet>
  );
}

function OwnCode({ account, onClose }: { account: AccountItem; onClose: () => void }) {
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
        npub={npub}
        src={scopeId === null ? null : profilePictureSrc(backend, scopeId, person?.pictureUrl ?? null)}
        address={profileAddress(person?.profile?.nip05)}
      />
      {/* Without a key there is nothing to show or to share. */}
      {npub && <CodeToShow npub={npub} name={name} />}
      <ScanButton onLeft={onClose} />
    </>
  );
}

/** `picture`: the picture of one's own code, whose card says "Message me here"; not for somebody else's. */
export function CodeToShow({ npub, name, picture = true }: { npub: string; name: string; picture?: boolean }) {
  const t = useT();
  const native = useShareText();
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState(false);
  const available = qrPath(profileLink(npub)) !== null;
  const sharePicture = async () => {
    setPreparing(true);
    await shareProfilePicture({ name, npub }).catch(() => setFailed(true));
    setPreparing(false);
  };
  return (
    <div className="own-code">
      <div className="own-code-tile">
        {available ? (
          <QrCode text={profileLink(npub)} label={t("profile.code")} />
        ) : (
          <div className="own-code-unavailable">
            <Icon name="qr-code" size={56} />
            <p>
              <b>{t("profile.code-unavailable")}</b>
            </p>
            <p>{t("profile.code-unavailable-hint")}</p>
          </div>
        )}
      </div>
      {available && <p className="profile-line">{t("profile.scan-to-connect")}</p>}
      <div className="own-code-buttons">
        <Button icon="share" data-testid="share-own-link" onClick={() => void shareProfileLink(npub, native)}>
          {t("profile.share")}
        </Button>
        <Button icon="copy" emphasis="secondary" data-testid="copy-own-link" onClick={() => void copyProfileLink(npub)}>
          {t("profile.copy-link")}
        </Button>
        {available && picture && (
          <Button
            icon="picture"
            emphasis="text"
            loading={preparing}
            data-testid="share-picture"
            onClick={() => void sharePicture()}
          >
            {t("profile.share-picture")}
          </Button>
        )}
      </div>
      {failed && (
        <ConfirmDialog
          title={t("profile.picture-failed")}
          message={t("profile.picture-failed-message")}
          cancelLabel={t("ui.close")}
          onClose={() => setFailed(false)}
          data-testid="picture-failed"
        />
      )}
    </div>
  );
}

/** New chat with its rows that lead to the own code and link. `Flow` is as of `NewChatButton`. */
export function NewChatWithSharing({ Flow }: { Flow?: ComponentType<NewChatSheetProps> }) {
  const { accounts, activeAccountRef } = useSession();
  const [showing, setShowing] = useState(false);
  const own = accounts.find(({ accountRef }) => accountRef === activeAccountRef)?.accountIdHex;
  const npub = own ? profileNpub(own) : null;
  // New chat is closed by being another one.
  const [visit, setVisit] = useState(0);
  const scanner = useScanner(() => setVisit((count) => count + 1));
  const native = useShareText();
  const sharing = npub
    ? {
        showCode: () => setShowing(true),
        shareLink: () => void shareProfileLink(npub, native),
        copyLink: () => void copyProfileLink(npub),
      }
    : {};
  return (
    <>
      <NewChatButton key={visit} Flow={Flow} actions={{ ...sharing, scan: scanner?.open }} />
      {scanner?.scanner}
      {showing && <ShareProfileSheet onClose={() => setShowing(false)} />}
    </>
  );
}
