// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invite links. A computer's "Invite people" (d-invite, #393): a new one-time invite link, shortened in the
// middle with Copy, its code beside it, "Turn off link" and "Done".
import { useEffect, useState } from "react";
import { useActiveScopeId } from "../../app/context";
import type { Invite } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { profilePictureSrc } from "../../backend/people";
import { useT } from "../../i18n";
import { Button, Dialog, ErrorState, LoadingState } from "../../ui";
import { useCopy } from "../../ui/Copy";
import { nameOf } from "../settings/account/rules";
import { useAccounts } from "../settings/account/useAccounts";
import "./profile.css";
import { Letter } from "./Letter";
import { QrCode } from "./QrImage";
import { copyInviteLink } from "./share";
import { type Invites, useInvites } from "./useInvites";

/** The link without its scheme, and with its middle left out when it is long: `on.peoples.chat/npub1qy…k7Qm`. */
export function shortLink(link: string, head = 20, tail = 6): string {
  const shown = link.replace(/^https?:\/\//, "");
  return shown.length <= head + tail + 1 ? shown : `${shown.slice(0, head)}…${shown.slice(-tail)}`;
}

/** Opens the dialog, each time with a new invite. `copy`: its link goes to the clipboard as well. */
export function useInviteDialog() {
  const invites = useInvites();
  const [making, setMaking] = useState<Promise<Invite> | null>(null);
  const start = () => {
    const next = invites.make(null);
    // Said in the dialog.
    next.catch(() => {});
    setMaking(next);
    return next;
  };
  return {
    open(copy = false) {
      const next = start();
      if (copy) void copyInviteLink(next);
    },
    /** Shows an invite that is out once more, with its own link (#396). */
    show(invite: Invite) {
      setMaking(Promise.resolve(invite));
    },
    dialog: making && (
      <InviteDialog making={making} invites={invites} onRetry={() => void start()} onClose={() => setMaking(null)} />
    ),
  };
}

type Shown = { status: "loading" } | { status: "failed" } | { status: "ready"; invite: Invite };

export function InviteDialog({
  making,
  invites,
  onRetry,
  onClose,
}: {
  making: Promise<Invite>;
  invites: Pick<Invites, "turnOff">;
  onRetry: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [shown, setShown] = useState<Shown>({ status: "loading" });
  const [turningOff, setTurningOff] = useState(false);
  useEffect(() => {
    let current = true;
    setShown({ status: "loading" });
    making.then(
      (invite) => current && setShown({ status: "ready", invite }),
      () => current && setShown({ status: "failed" }),
    );
    return () => {
      current = false;
    };
  }, [making]);
  const invite = shown.status === "ready" ? shown.invite : null;

  const turnOff = async () => {
    if (!invite) return;
    setTurningOff(true);
    const done = await invites.turnOff(invite.token);
    setTurningOff(false);
    if (done) onClose();
  };

  return (
    <Dialog title={t("people.invite-people")} dismissible={!turningOff} onClose={onClose} data-testid="invite-dialog">
      <div className="invite-dialog">
        <p className="invite-hint">{t("people.invite-hint")}</p>
        {shown.status === "loading" && <LoadingState />}
        {shown.status === "failed" && (
          <ErrorState title={t("people.invite-make-failed")} onRetry={onRetry} data-testid="invite-failed" />
        )}
        {invite && <LinkAndCode link={invite.link} />}
        <div className="invite-actions">
          {invite && (
            <Button
              size="compact"
              emphasis="danger-text"
              loading={turningOff}
              data-testid="invite-turn-off"
              onClick={() => void turnOff()}
            >
              {t("people.invite-turn-off")}
            </Button>
          )}
          <Button size="compact" emphasis="secondary" disabled={turningOff} data-testid="invite-done" onClick={onClose}>
            {t("profile.done")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function LinkAndCode({ link }: { link: string }) {
  const t = useT();
  const { state } = useAccounts();
  const backend = useBackend();
  const scopeId = useActiveScopeId();
  const own = state.status === "ready" ? state.active : null;
  const { copied, copy } = useCopy(link);
  return (
    <div className="invite-link-and-code">
      <div className="invite-link-side">
        <span className="ui-visually-hidden" title={link} aria-label={link} data-testid="invite-link">
          {shortLink(link)}
        </span>
        <div className="invite-link-buttons">
          <Button
            icon={copied ? "tick" : undefined}
            data-testid="invite-copy"
            onClick={() => void copy()}
          >
            {copied ? t("ui.copied") : t("people.copy-link")}
          </Button>
        </div>
        <p className="invite-terms">{t("people.invite-terms")}</p>
      </div>
      <div className="invite-code" data-testid="invite-code">
        {state.status === "loading" ? (
          <LoadingState />
        ) : (
          <Letter
            from={{
              name: nameOf(own ?? { displayName: null, npub: null }),
              publicKey: own?.accountIdHex ?? "",
              src: scopeId === null ? null : profilePictureSrc(backend, scopeId, own?.pictureUrl ?? null),
            }}
          >
            <QrCode text={link} label={t("people.invite-code")} />
          </Letter>
        )}
      </div>
    </div>
  );
}
