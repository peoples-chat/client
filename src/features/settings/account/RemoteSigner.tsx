// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/
// RemoteSignerAccountSection.kt, and the reading of the status of state/AppStateRemoteSigners.kt. Layout: m-account
// In place of the private key, for an account whose key a remote signer holds: who holds it, how the signer is, and the
// way back where it needs one.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountItem, Nip46Permissions, RemoteSignerAccountStatus, SignerAction } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { openExternal } from "../../../backend/external";
import { useT, userFacingError } from "../../../i18n";
import {
  Button,
  ConfirmDialog,
  Dialog,
  Icon,
  type IconName,
  ListRow,
  SectionHeading,
  Sheet,
  Spinner,
} from "../../../ui";
import { PermissionReview } from "../../onboarding/remoteSigner/PermissionReview";
import { RemoteSignerFlow } from "../../onboarding/remoteSigner/RemoteSignerFlow";
import { signerActionLabel, signerStatusText } from "./remoteSignerRules";

/** As White Noise's REMOTE_SIGNER_STATUS_INTERVAL_MS: MDK's status is local, so reading it often costs nothing. */
export const statusIntervalMs = 2_000;

const actionIcon: Record<SignerAction, IconName> = {
  retry: "link",
  openApproval: "arrow-up-right",
  finishApproval: "tick",
  review: "shield-check",
  pairAgain: "qr-code",
  disconnect: "close",
};

type Loaded = { status: "loading" } | { status: "failed"; error: unknown } | { status: "ready"; signer: RemoteSignerAccountStatus | null };

export function RemoteSignerSection({ account }: { account: AccountItem }) {
  const t = useT();
  const { commands } = useBackend();
  const accountRef = account.label;
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [opened, setOpened] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"disconnect" | "pairAgain" | null>(null);
  const [review, setReview] = useState<Nip46Permissions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const read = useCallback(async () => {
    try {
      const signer = await unwrap(commands.remoteSignerStatus(accountRef));
      if (alive.current) setLoaded({ status: "ready", signer });
    } catch (failure) {
      if (alive.current) setLoaded((now) => (now.status === "ready" ? now : { status: "failed", error: failure }));
    }
  }, [commands, accountRef]);

  useEffect(() => {
    alive.current = true;
    void read();
    const timer = setInterval(() => void read(), statusIntervalMs);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [read]);

  /** Runs an action; its answer, where it has one, is the status from then on. */
  const run = async (action: () => Promise<RemoteSignerAccountStatus | null | void>) => {
    setError(null);
    try {
      const signer = await action();
      if (alive.current && signer !== undefined) setLoaded({ status: "ready", signer });
    } catch (failure) {
      if (alive.current) setError(userFacingError(failure));
    }
  };

  if (loaded.status === "loading") {
    return (
      <>
        <SectionHeading>{t("remoteSigner.title")}</SectionHeading>
        <p className="settings-hint signer-status-loading" role="status" data-testid="signer-status-loading">
          <Spinner size={16} /> {t("remoteSigner.status-loading")}
        </p>
      </>
    );
  }
  if (loaded.status === "failed") {
    return (
      <>
        <SectionHeading>{t("remoteSigner.title")}</SectionHeading>
        <p className="settings-error" role="alert" data-testid="signer-status-failed">
          {t("remoteSigner.status-failed")} {userFacingError(loaded.error)}
        </p>
        <ListRow icon="link" label={t("ui.retry")} onClick={() => void read()} data-testid="signer-status-retry" />
      </>
    );
  }
  const { signer } = loaded;
  // An account with a key of its own.
  if (!signer) {
    return (
      <>
        <SectionHeading>{t("accountSettings.private-key")}</SectionHeading>
        <p className="settings-hint" data-testid="cannot-export">
          {t("accountSettings.cannot-export")}
        </p>
      </>
    );
  }

  const approval = signer.health === "approvalNeeded" ? signer.approval : null;
  // "I've finished" comes only once the page was opened here, so a check is never confirmed unseen.
  const pageOpened = opened !== null && opened === approval?.requestId;
  const actions = signer.actions.filter((action) => action !== "finishApproval" || pageOpened);
  const act = (action: SignerAction) => {
    switch (action) {
      case "retry":
        void run(() => unwrap(commands.reconnectRemoteSigner(accountRef)));
        return;
      case "openApproval":
        // "I've finished" comes only once the page was opened, so a check is never confirmed unseen.
        if (approval?.host) {
          const { url, requestId } = approval;
          void openExternal(url).then((done) => {
            if (done && alive.current) setOpened(requestId);
          });
        }
        return;
      case "finishApproval":
        if (approval) void run(() => unwrap(commands.completeRemoteSignerApproval(accountRef, approval.requestId)));
        return;
      case "review":
        void run(async () => {
          const permissions = await unwrap(commands.reviewRemoteSignerPermissions(accountRef));
          if (alive.current) setReview(permissions);
        });
        return;
      case "pairAgain":
      case "disconnect":
        setDialog(action);
        return;
    }
  };

  return (
    <>
      <SectionHeading>{t("remoteSigner.title")}</SectionHeading>
      <section
        className={`signer-callout${signer.health === "pairingEnded" ? " signer-callout-failed" : ""}`}
        aria-live="polite"
        data-testid="signer-info"
        data-health={signer.health}
      >
        <Icon name={signer.health === "pairingEnded" ? "info" : "key"} size={22} />
        <div>
          <h3>{t("remoteSigner.signed-in")}</h3>
          <p>{t("remoteSigner.owns-key")}</p>
          <p data-testid="signer-status">{signerStatusText(t, signer)}</p>
        </div>
      </section>
      {actions.map((action) => (
        <ListRow
          key={action}
          icon={actionIcon[action]}
          danger={action === "disconnect"}
          label={t(signerActionLabel[action])}
          onClick={() => act(action)}
          data-testid={`signer-${action}`}
        />
      ))}
      {error && (
        <p className="settings-error" role="alert" data-testid="signer-action-error">
          {error}
        </p>
      )}
      {dialog === "disconnect" && (
        <ConfirmDialog
          title={t("remoteSigner.disconnect-title")}
          message={t("remoteSigner.disconnect-body")}
          action={{ label: t("remoteSigner.disconnect-confirm"), destructive: true }}
          onConfirm={() => {
            setDialog(null);
            void run(() => unwrap(commands.disconnectRemoteSigner(accountRef)));
          }}
          onClose={() => setDialog(null)}
          data-testid="signer-disconnect-question"
        />
      )}
      {dialog === "pairAgain" && (
        <Sheet title={t("remoteSigner.action-pair-again")} onClose={() => setDialog(null)} data-testid="signer-pair-sheet">
          <div className="add-profile">
            <RemoteSignerFlow
              repair={{ accountRef, accountIdHex: account.accountIdHex }}
              onClose={() => setDialog(null)}
              onFinished={() => {
                setDialog(null);
                void read();
              }}
            />
          </div>
        </Sheet>
      )}
      {review && (
        <Dialog title={t("remoteSigner.review-title")} onClose={() => setReview(null)} data-testid="signer-review-dialog">
          <div className="account-sheet">
            <PermissionReview permissions={review} />
            <Button
              data-testid="signer-review-approve"
              onClick={() => {
                const reviewed = review;
                setReview(null);
                void run(() => unwrap(commands.approveRemoteSignerPermissions(accountRef, reviewed)));
              }}
            >
              {t("remoteSigner.review-approve")}
            </Button>
            <Button emphasis="secondary" onClick={() => setReview(null)}>
              {t("ui.cancel")}
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
