// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/DeviceLinkApprovalView.swift. Layout: m-device-link,
// board 7.9.14 (UI spec U33)
// On a device that is signed in: a device that signed in with the profile key asks to be linked. In White Noise the user
// compares MDK's emoji here and links it. Devices link by QR code only (Brian, 2026-12-10, #473: no "Do they match?"
// anywhere), so this sheet shows no emoji and no way to link: it says to link by code, and offers "This was not me" and
// "Not now".
import { useState } from "react";
import type { DeviceLinkPrompt } from "../../backend/backend";
import { useLanguage, useT } from "../../i18n";
import { Button, ConfirmDialog, type IconName, Sheet } from "../../ui";
import { RunError, StatusHeader, useRun } from "./LinkParts";
import { canDecline, promptSummary } from "./presentation";
import { now, useDeviceLinks } from "./useDeviceLinks";

export function ApprovalSheet({ promptId }: { promptId: string }) {
  const t = useT();
  const { links } = useDeviceLinks();
  const prompt = links.prompt(promptId);
  const { busy, error, run } = useRun();
  const [mismatch, setMismatch] = useState(false);
  const close = () => links.sheetDismissed(promptId);
  const declinable = prompt !== undefined && canDecline(prompt.state);
  const decline = () =>
    run("decline", async () => {
      await links.decline(promptId);
      links.sheetDismissed(promptId);
    });

  return (
    <Sheet title={t("devices.link-new-title")} onClose={close} data-testid="approve-link">
      <div className="device-flow">
        {prompt ? (
          <Content
            prompt={prompt}
            busy={busy}
            onMismatch={() => setMismatch(true)}
            onDecline={decline}
            onClose={close}
          />
        ) : (
          <p className="device-note" role="status" data-testid="request-gone">
            {t("devices.request-gone")}
          </p>
        )}
        <RunError error={error} />
        {/* While MDK waits for a comparison, Not now is beside This was not me. */}
        {declinable && prompt?.state.type !== "comparing" && (
          <Button
            emphasis="text"
            size="standard"
            loading={busy === "decline"}
            disabled={busy !== null && busy !== "decline"}
            data-testid="not-now"
            onClick={decline}
          >
            {t("devices.not-now")}
          </Button>
        )}
      </div>
      {mismatch && (
        <ConfirmDialog
          title={t("devices.mismatch-title")}
          message={t("devices.mismatch-alert")}
          cancelLabel={t("devices.ok")}
          data-testid="mismatch-alert"
          onClose={() => {
            setMismatch(false);
            // The request may have ended already; either way it is not linked.
            void links.decline(promptId).catch(() => {});
            links.sheetDismissed(promptId);
          }}
        />
      )}
    </Sheet>
  );
}

function Content({
  prompt,
  busy,
  onMismatch,
  onDecline,
  onClose,
}: {
  prompt: DeviceLinkPrompt;
  busy: string | null;
  onMismatch: () => void;
  onDecline: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const summary = promptSummary(prompt.state, t, now(), locale);
  const status = (icon: IconName, tone: "accent" | "success" | "warning", title: string, done: boolean, progress = false) => (
    <>
      <StatusHeader icon={icon} tone={tone} title={title} message={summary} progress={progress} />
      {done && (
        <div className="device-actions">
          <Button emphasis="secondary" data-testid="approve-done" onClick={onClose}>
            {t(tone === "success" ? "devices.done" : "devices.close")}
          </Button>
        </div>
      )}
    </>
  );
  switch (prompt.state.type) {
    case "comparing":
      return <CodeOnly busy={busy} onMismatch={onMismatch} onDecline={onDecline} />;
    case "preparing":
      return (
        <StatusHeader icon="clock" progress title={t("devices.checking-title")} message={t("devices.checking-message")} />
      );
    case "linking":
      return status("link", "accent", t("devices.linking-title"), true, true);
    case "linked":
      return status("tick", "success", t("devices.device-linked"), true);
    case "addedElsewhere":
      return status("tick", "success", t("devices.already-linked-title"), true);
    case "cannotLink":
      // What it lacks is for diagnostics, not for the screen.
      return status("info", "warning", t("devices.cannot-link-title"), false);
    case "competingRequests":
    case "rateLimited":
    case "tooManyDevices":
      return status("info", "warning", t("devices.cannot-link-now-title"), false);
    case "ended":
      return status("info", "warning", t("devices.not-linked-title"), true);
  }
}

/** In place of White Noise's comparison: how devices link, and the two answers that link nothing. */
function CodeOnly({ busy, onMismatch, onDecline }: { busy: string | null; onMismatch: () => void; onDecline: () => void }) {
  const t = useT();
  return (
    <>
      <StatusHeader icon="info" tone="warning" title={t("devices.code-only-title")} message={t("devices.code-only-message")} />
      <div className="device-actions" data-testid="code-only">
        <div className="device-approve-others">
          <Button emphasis="danger-text" size="standard" disabled={busy !== null} data-testid="mismatch" onClick={onMismatch}>
            {t("devices.approve-not-me")}
          </Button>
          <Button
            emphasis="text"
            size="standard"
            loading={busy === "decline"}
            disabled={busy !== null && busy !== "decline"}
            data-testid="not-now"
            onClick={onDecline}
          >
            {t("devices.not-now")}
          </Button>
        </div>
      </div>
    </>
  );
}
