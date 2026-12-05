// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/DeviceLinkApprovalView.swift. Layout: m-device-link
// On a device that is signed in: a new device asks to be linked. The user compares the emoji, names the device, and
// links it or says Not Now.
import { useState } from "react";
import type { DeviceLinkPrompt } from "../../backend/backend";
import { useLanguage, useT } from "../../i18n";
import { Button, ConfirmDialog, type IconName, SectionHeading, Sheet, SwitchRow, TextField } from "../../ui";
import { usePhoneSystem } from "../lock/phoneSystem";
import { EmojiCode, RunError, StatusHeader, useRun } from "./LinkParts";
import { defaultDeviceName } from "./NewDeviceLinkSheet";
import { canDecline, isLabelTooLong, promptSummary, validLabel } from "./presentation";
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

  return (
    <Sheet title={t("devices.link-new-title")} onClose={close} data-testid="approve-link">
      <div className="device-flow">
        {prompt ? (
          <Content prompt={prompt} busy={busy} run={run} onMismatch={() => setMismatch(true)} onClose={close} />
        ) : (
          <p className="device-note" role="status" data-testid="request-gone">
            {t("devices.request-gone")}
          </p>
        )}
        <RunError error={error} />
        {declinable && (
          <Button
            emphasis="text"
            size="standard"
            loading={busy === "decline"}
            disabled={busy !== null && busy !== "decline"}
            data-testid="not-now"
            onClick={() =>
              run("decline", async () => {
                await links.decline(promptId);
                links.sheetDismissed(promptId);
              })
            }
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
  run,
  onMismatch,
  onClose,
}: {
  prompt: DeviceLinkPrompt;
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>) => void;
  onMismatch: () => void;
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
      return <Compare prompt={prompt} code={prompt.state.code} busy={busy} run={run} onMismatch={onMismatch} />;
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
}: {
  prompt: DeviceLinkPrompt;
  code: Parameters<typeof EmojiCode>[0]["code"];
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>) => void;
  onMismatch: () => void;
}) {
  const t = useT();
  const { links, state } = useDeviceLinks();
  const system = usePhoneSystem();
  const [label, setLabel] = useState(() => t("devices.new-device"));
  const [ownLabel, setOwnLabel] = useState(() => defaultDeviceName(system, t));
  const [addToAllChats, setAddToAllChats] = useState(true);
  const [bringHistory, setBringHistory] = useState(true);
  // This device has no name yet, as before its first link: ask for one too, so the new device never lists it unnamed.
  const needsOwnName = (thisDevice(state)?.label.trim() ?? "") === "";
  const valid = validLabel(label) !== null && (!needsOwnName || validLabel(ownLabel) !== null);

  const link = () => {
    const name = validLabel(label);
    const own = needsOwnName ? validLabel(ownLabel) : null;
    if (name === null || (needsOwnName && own === null)) return;
    run("link", () => links.link(prompt.promptId, { label: name, addToAllChats, bringHistory }, own));
  };

  return (
    <>
      <StatusHeader icon="eye" title={t("devices.compare-title")} message={t("devices.approve-compare-message")} />
      <EmojiCode code={code} />
      <section className="device-form" aria-labelledby="new-device-heading">
        <SectionHeading id="new-device-heading">{t("devices.new-device")}</SectionHeading>
        <TextField
          label={t("devices.device-name")}
          value={label}
          autoCapitalize="words"
          enterKeyHint="done"
          error={isLabelTooLong(label) ? t("devices.label-too-long") : undefined}
          disabled={busy !== null}
          onChange={setLabel}
          data-testid="new-device-name"
        />
        <SwitchRow
          label={t("devices.add-to-all-chats")}
          checked={addToAllChats}
          disabled={busy !== null}
          onChange={setAddToAllChats}
          data-testid="add-to-all-chats"
        />
        <SwitchRow
          label={t("devices.bring-history")}
          checked={bringHistory}
          disabled={busy !== null}
          onChange={setBringHistory}
          data-testid="bring-history"
        />
        <p className="device-footnote">{t("devices.choices-footer")}</p>
      </section>
      {needsOwnName && (
        <section className="device-form" aria-labelledby="own-device-heading">
          <SectionHeading id="own-device-heading">{t("devices.this-device-heading")}</SectionHeading>
          <TextField
            label={t("devices.this-device-name")}
            value={ownLabel}
            autoCapitalize="words"
            enterKeyHint="done"
            error={isLabelTooLong(ownLabel) ? t("devices.label-too-long") : undefined}
            disabled={busy !== null}
            onChange={setOwnLabel}
            data-testid="this-device-name"
          />
          <p className="device-footnote">{t("devices.own-name-footer")}</p>
        </section>
      )}
      <div className="device-actions">
        <Button
          loading={busy === "link"}
          disabled={!valid || (busy !== null && busy !== "link")}
          data-testid="link-device"
          onClick={link}
        >
          {t("devices.match-and-link")}
        </Button>
        <Button emphasis="danger-text" disabled={busy !== null} data-testid="mismatch" onClick={onMismatch}>
          {t("devices.they-dont-match")}
        </Button>
      </div>
    </>
  );
}
