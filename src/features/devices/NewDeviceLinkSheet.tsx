// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/NewDeviceLinkView.swift (NewDeviceLinkView,
// NameThisDeviceField) and LinkThisDeviceCopy.swift. Layout: m-device-link, d-link
// On a new device: ask a device that is signed in to this profile to link this one, compare the emoji, and wait for the
// other device to add it.
import { useEffect, useRef, useState } from "react";
import type { LinkedDevice, PhoneSystem } from "../../backend/backend";
import { type Translate, useT } from "../../i18n";
import { Button, InfoCard, Sheet, TextField } from "../../ui";
import { usePhoneSystem } from "../lock/phoneSystem";
import { EmojiCode, RunError, StatusHeader, Steps, useRun } from "./LinkParts";
import { LinkChatsSummary, OpenSyncStatus } from "./LinkSummary";
import { endMessage, isLabelTooLong, type NewDeviceStep, openingStep, validLabel } from "./presentation";
import { hasDeviceGroup, stalledOf, stepOf, thisDevice, warnsBeforeMove } from "./store";
import { useDeviceLinks } from "./useDeviceLinks";

/** The name this device has until the user gives it one: what it is. */
export function defaultDeviceName(system: PhoneSystem | null, t: Translate): string {
  if (system === "ios") return t("devices.kind-iphone");
  if (system === "android") return t("devices.kind-android");
  return t("devices.kind-computer");
}

export function NewDeviceLinkSheet() {
  const t = useT();
  const { links, state } = useDeviceLinks();
  const { busy, error, run } = useRun();
  // A link of an earlier attempt that finished is history: the flow opens on the intro, until the user starts.
  const [started, setStarted] = useState(() => openingStep(state.snapshot?.newDevice ?? null).type !== "intro");
  // The user said the emoji differ; the reason MDK gives then only says "cancelled".
  const [mismatch, setMismatch] = useState(false);
  const step: NewDeviceStep = started ? stepOf(state) : openingStep(state.snapshot?.newDevice ?? null);
  const me = thisDevice(state);

  const start = () =>
    run("start", async () => {
      setMismatch(false);
      await links.startLink();
      setStarted(true);
    });

  // Opened from "Signed in on another device?": the link starts at once.
  const startOnOpen = useRef(start);
  useEffect(() => {
    if (links.consumeStartsLinkOnPresent()) startOnOpen.current();
  }, [links]);

  return (
    <Sheet title={t("devices.link-this-title")} onClose={() => links.sheetDismissed()} data-testid="new-device-link">
      <div className="device-flow" data-step={step.type}>
        <Content step={step} mismatch={mismatch} />
        {step.type === "intro" && hasDeviceGroup(state) && !stalledOf(state) && (
          <p className="device-note">{t("devices.already-linked-move")}</p>
        )}
        {step.type === "intro" && warnsBeforeMove(state) && (
          <InfoCard icon="info" tone="warning">
            {t("devices.finish-before-move")}
          </InfoCard>
        )}
        {step.type === "linked" && me && <NameThisDevice key={me.slotIdHex} device={me} />}
        <RunError error={error} />
        <div className="device-actions">
          {step.type === "intro" && (
            <Button loading={busy === "start"} data-testid="start-linking" onClick={start}>
              {t("devices.start-linking")}
            </Button>
          )}
          {(step.type === "waitingForAnswer" || step.type === "waitingForOtherDevice" || step.type === "joining") && (
            <Button
              emphasis="secondary"
              loading={busy === "cancel"}
              data-testid="cancel-linking"
              onClick={() => run("cancel", links.cancelLink)}
            >
              {t("devices.cancel-linking")}
            </Button>
          )}
          {step.type === "comparing" && (
            <>
              <Button
                loading={busy === "match"}
                disabled={busy !== null && busy !== "match"}
                data-testid="they-match"
                onClick={() => run("match", links.confirmMatch)}
              >
                {t("devices.they-match")}
              </Button>
              <Button
                emphasis="danger-text"
                disabled={busy !== null}
                data-testid="they-dont-match"
                onClick={() =>
                  run("mismatch", async () => {
                    setMismatch(true);
                    await links.cancelLink();
                  })
                }
              >
                {t("devices.they-dont-match")}
              </Button>
            </>
          )}
          {step.type === "linked" && (
            <>
              <Button data-testid="link-done" onClick={() => links.sheetDismissed()}>
                {t("devices.done")}
              </Button>
              <OpenSyncStatus onOpen={() => links.sheetDismissed()} />
            </>
          )}
          {step.type === "ended" && (
            <>
              <Button loading={busy === "start"} data-testid="try-again" onClick={start}>
                {t("devices.try-again")}
              </Button>
              <Button emphasis="secondary" data-testid="link-close" onClick={() => links.sheetDismissed()}>
                {t("devices.close")}
              </Button>
            </>
          )}
        </div>
      </div>
    </Sheet>
  );
}

function Content({ step, mismatch }: { step: NewDeviceStep; mismatch: boolean }) {
  const t = useT();
  switch (step.type) {
    case "intro":
      return (
        <>
          <StatusHeader icon="link" title={t("devices.link-this-device")} message={t("devices.link-intro")} />
          <Steps steps={[t("devices.link-step-1"), t("devices.link-step-2"), t("devices.link-step-3")]} />
        </>
      );
    case "waitingForAnswer":
      return <StatusHeader icon="clock" progress title={t("devices.waiting-title")} message={t("devices.waiting-message")} />;
    case "comparing":
      return (
        <>
          <StatusHeader icon="eye" title={t("devices.compare-title")} message={t("devices.compare-message")} />
          <EmojiCode code={step.code} />
        </>
      );
    case "waitingForOtherDevice":
      return (
        <StatusHeader
          icon="clock"
          progress
          title={t("devices.confirm-other-title")}
          message={t("devices.confirm-other-message")}
        />
      );
    case "joining":
      return <StatusHeader icon="link" progress title={t("devices.linking-title")} message={t("devices.joining-message")} />;
    case "linked":
      // Every link ends in a summary of its chats (#424, UI spec U35; boards 7.3.4 and 7.3.8).
      return <LinkChatsSummary />;
    case "ended":
      return (
        <StatusHeader
          icon={mismatch ? "shield" : "close"}
          tone="warning"
          title={t("devices.not-linked-title")}
          message={mismatch ? t("devices.mismatch-message") : endMessage(step.reason, t)}
        />
      );
  }
}

/**
 * On the new device after linking: replaces the name the approving device gave it. Saving renames it in the list, so every
 * device shows the new name.
 */
function NameThisDevice({ device }: { device: LinkedDevice }) {
  const t = useT();
  const { links } = useDeviceLinks();
  const system = usePhoneSystem();
  const fallback = defaultDeviceName(system, t);
  // The approving device's default says nothing about this one: offer what it is instead.
  const initial = device.label.trim() === "" || device.label.trim() === t("devices.new-device") ? fallback : device.label;
  const [draft, setDraft] = useState<string | null>(null);
  // The draft as it is now, not as it was when Save was pressed: the answer can come after another edit.
  const liveDraft = useRef<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useRun();
  const text = draft ?? initial;
  const tooLong = isLabelTooLong(text);

  const save = () => {
    const label = validLabel(text);
    if (label === null) return;
    run("save", async () => {
      await links.rename(device.slotIdHex, label);
      // Only the name that was sent is saved; a newer edit still needs Save.
      const now = liveDraft.current;
      setSaved(now === null || validLabel(now) === label);
    });
  };

  return (
    <div className="device-name-field">
      <h3 className="device-subheading">{t("devices.name-this-device")}</h3>
      <TextField
        label={t("devices.device-name")}
        hideLabel
        value={text}
        placeholder={fallback}
        autoCapitalize="words"
        error={tooLong ? t("devices.label-too-long") : (error ?? undefined)}
        onChange={(value) => {
          liveDraft.current = value;
          setDraft(value);
          setSaved(false);
        }}
        onSubmit={save}
        data-testid="own-name"
      />
      {saved ? (
        <p className="device-saved" role="status" data-testid="name-saved">
          {t("devices.name-saved")}
        </p>
      ) : (
        <Button
          size="standard"
          emphasis="secondary"
          loading={busy === "save"}
          disabled={validLabel(text) === null}
          data-testid="save-own-name"
          onClick={save}
        >
          {t("devices.save-name")}
        </Button>
      )}
    </div>
  );
}
