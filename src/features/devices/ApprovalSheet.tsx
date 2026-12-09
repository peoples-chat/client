// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/DeviceLinkApprovalView.swift. Layout: m-device-link,
// board 7.9.14 (UI spec U33)
// On a device that is signed in: a new device asks to be linked. The user compares the emoji and links it, says it was
// not them, or says Not now. Unlike White Noise there is no name field and no switches: the device is named on its own
// page, and both choices are sent on (they stay on the device's page).
import { useState } from "react";
import type { DeviceLinkPrompt } from "../../backend/backend";
import { useLanguage, useT } from "../../i18n";
import { Button, ConfirmDialog, type IconName, Sheet } from "../../ui";
import { usePhoneSystem } from "../lock/phoneSystem";
import { EmojiCode, RunError, StatusHeader, useRun } from "./LinkParts";
import { defaultDeviceName } from "./NewDeviceLinkSheet";
import { canDecline, promptSummary } from "./presentation";
import { thisDevice } from "./store";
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
            run={run}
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
        {/* While comparing, Not now is beside the link button. */}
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

type Run = (key: string, action: () => Promise<unknown>) => void;

function Content({
  prompt,
  busy,
  run,
  onMismatch,
  onDecline,
  onClose,
}: {
  prompt: DeviceLinkPrompt;
  busy: string | null;
  run: Run;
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
      return (
        <Compare
          prompt={prompt}
          code={prompt.state.code}
          busy={busy}
          run={run}
          onMismatch={onMismatch}
          onDecline={onDecline}
        />
      );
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

function Compare({
  prompt,
  code,
  busy,
  run,
  onMismatch,
  onDecline,
}: {
  prompt: DeviceLinkPrompt;
  code: Parameters<typeof EmojiCode>[0]["code"];
  busy: string | null;
  run: Run;
  onMismatch: () => void;
  onDecline: () => void;
}) {
  const t = useT();
  const { links, state } = useDeviceLinks();
  const system = usePhoneSystem();

  // The new device is "New device" until it is renamed; on the new device the name field offers what it is instead
  // ("iPhone", "Computer"). This device, while it has no name yet, is named what it is, so the new one never lists it
  // unnamed.
  const link = () => {
    const own = (thisDevice(state)?.label.trim() ?? "") === "" ? defaultDeviceName(system, t) : null;
    const choices = { label: t("devices.new-device"), addToAllChats: true, bringHistory: true };
    run("link", () => links.link(prompt.promptId, choices, own));
  };

  return (
    <>
      <StatusHeader icon="eye" title={t("devices.compare-title")} message={t("devices.approve-compare-message")} />
      <EmojiCode code={code} />
      <div className="device-actions">
        <Button
          loading={busy === "link"}
          disabled={busy !== null && busy !== "link"}
          data-testid="link-device"
          onClick={link}
        >
          {t("devices.match-link-it")}
        </Button>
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
