// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/LinkedDeviceDetailView.swift. Layout: the rows and
// switches of m-devices, in a sheet
// One linked device: its name, what it does when linked to chats, and removing it. The values are the list's; a change
// shows as pending until MDK says it.
import { useEffect, useRef, useState } from "react";
import type { LinkedDevice } from "../../backend/backend";
import { useLanguage, useT } from "../../i18n";
import { Button, ConfirmDialog, InfoCard, SectionHeading, Sheet, SwitchRow, TextField } from "../../ui";
import { RunError, useRun } from "./LinkParts";
import { canRemove, clientLine, deviceName, deviceStatus, isLabelTooLong, lastActive, offersInactiveChoice } from "./presentation";
import { now, useDeviceLinks } from "./useDeviceLinks";

type Setting = "addToAllChats" | "bringHistory" | "keepWhileInactive";

export function DeviceDetailSheet({ slotIdHex, onClose }: { slotIdHex: string; onClose: () => void }) {
  const t = useT();
  const { state } = useDeviceLinks();
  const device = state.devices?.find((known) => known.slotIdHex === slotIdHex) ?? null;
  const seen = useRef(device !== null);

  // A removed device leaves the list: back to it.
  useEffect(() => {
    if (device) seen.current = true;
    else if (seen.current) onClose();
  }, [device, onClose]);

  return (
    <Sheet title={device ? deviceName(device, t) : t("devices.title")} onClose={onClose} data-testid="device-detail">
      {device ? (
        <Detail device={device} />
      ) : (
        <p className="device-note" role="status">
          {t("devices.device-gone")}
        </p>
      )}
    </Sheet>
  );
}

function Detail({ device }: { device: LinkedDevice }) {
  const t = useT();
  const { locale } = useLanguage();
  const { links, state } = useDeviceLinks();
  const { busy, error, run } = useRun();
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [pending, setPending] = useState<Partial<Record<Setting, boolean>>>({});
  const [confirmsRemoval, setConfirmsRemoval] = useState(false);

  // A pending change goes once the list agrees with it.
  useEffect(() => {
    setPending((before) => {
      const left = Object.entries(before).filter(([setting, value]) => device[setting as Setting] !== value);
      return left.length === Object.keys(before).length ? before : Object.fromEntries(left);
    });
  }, [device]);

  const draft = nameDraft ?? device.label;
  const changed = nameDraft !== null && nameDraft.trim() !== device.label;
  const tooLong = isLabelTooLong(draft);
  const saveName = () => {
    if (!changed || tooLong) return;
    const text = draft;
    run("rename", async () => {
      await links.rename(device.slotIdHex, text.trim());
      // What was typed while it saved stays.
      setNameDraft((now) => (now === text ? null : now));
    });
  };

  const set = (setting: Setting, value: boolean) => {
    if (busy !== null) return;
    setPending((before) => ({ ...before, [setting]: value }));
    run("setting", async () => {
      try {
        await links.updateSettings(device.slotIdHex, { [setting]: value });
      } catch (failure) {
        setPending((before) => {
          const { [setting]: _, ...rest } = before;
          return rest;
        });
        throw failure;
      }
    });
  };
  const value = (setting: Setting) => pending[setting] ?? device[setting];

  const client = clientLine(device);
  const active = lastActive(device, t, now(), locale);
  const status = deviceStatus(device, t);
  const linker = device.linkedBySlotIdHex
    ? state.devices?.find(({ slotIdHex }) => slotIdHex === device.linkedBySlotIdHex)
    : undefined;
  const name = deviceName(device, t);

  return (
    <div className="device-flow device-detail-sheet">
      <section className="device-form" aria-labelledby="device-name-heading">
        <SectionHeading id="device-name-heading">{t("devices.name")}</SectionHeading>
        <TextField
          label={t("devices.device-name")}
          value={draft}
          autoCapitalize="words"
          enterKeyHint="done"
          error={tooLong ? t("devices.label-too-long") : undefined}
          helper={tooLong ? undefined : t("devices.name-footer")}
          onChange={setNameDraft}
          onSubmit={saveName}
          trailing={
            changed ? (
              <Button
                size="compact"
                emphasis="text"
                disabled={tooLong}
                loading={busy === "rename"}
                data-testid="save-name"
                onClick={saveName}
              >
                {t("devices.save")}
              </Button>
            ) : undefined
          }
          data-testid="device-name"
        />
      </section>
      <dl className="device-facts" data-testid="device-facts">
        {client && <Fact label={t("devices.app")} value={client} />}
        <Fact
          label={t("devices.linked")}
          value={new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }).format(
            new Date(device.linkedAt * 1000),
          )}
        />
        {active && <Fact label={t("devices.activity")} value={active} />}
        {status && <Fact label={t("devices.status")} value={status} />}
        {linker && <Fact label={t("devices.linked-by")} value={deviceName(linker, t)} />}
      </dl>
      {offersInactiveChoice(device) && (
        <section className="device-card" data-testid="inactive-choice">
          <InfoCard icon="clock" tone="warning">
            {t("devices.inactive-message")}
          </InfoCard>
          <div className="device-actions device-actions-row">
            <Button
              size="standard"
              emphasis="secondary"
              disabled={busy !== null}
              data-testid="keep-device"
              onClick={() => set("keepWhileInactive", true)}
            >
              {t("devices.keep-device")}
            </Button>
            <Button
              size="standard"
              emphasis="danger-text"
              disabled={busy !== null}
              onClick={() => setConfirmsRemoval(true)}
            >
              {t("devices.remove-this-device")}
            </Button>
          </div>
        </section>
      )}
      <section className="device-form" aria-labelledby="device-chats-heading">
        <SectionHeading id="device-chats-heading">{t("devices.chats")}</SectionHeading>
        <SwitchRow
          label={t("devices.add-to-all-chats")}
          checked={value("addToAllChats")}
          disabled={busy !== null}
          onChange={(checked) => set("addToAllChats", checked)}
          data-testid="setting-add-to-all-chats"
        />
        <SwitchRow
          label={t("devices.bring-history")}
          checked={value("bringHistory")}
          disabled={busy !== null}
          onChange={(checked) => set("bringHistory", checked)}
          data-testid="setting-bring-history"
        />
        {!device.isThisDevice && (
          <SwitchRow
            label={t("devices.keep-while-inactive")}
            checked={value("keepWhileInactive")}
            disabled={busy !== null}
            onChange={(checked) => set("keepWhileInactive", checked)}
            data-testid="setting-keep-while-inactive"
          />
        )}
        <p className="device-footnote">{t("devices.settings-footer")}</p>
      </section>
      <RunError error={error} />
      {device.isThisDevice ? (
        <p className="device-footnote" data-testid="sign-out-hint">
          {t("devices.sign-out-hint")}
        </p>
      ) : (
        canRemove(device) && (
          <Button
            emphasis="danger"
            size="standard"
            loading={busy === "remove"}
            disabled={busy !== null && busy !== "remove"}
            data-testid="remove-device"
            onClick={() => setConfirmsRemoval(true)}
          >
            {t("devices.remove-device")}
          </Button>
        )
      )}
      {confirmsRemoval && (
        <ConfirmDialog
          title={t("devices.remove-title", { name })}
          message={t("devices.remove-message")}
          action={{ label: t("devices.remove"), destructive: true }}
          data-testid="remove-confirm"
          onClose={() => setConfirmsRemoval(false)}
          onConfirm={() => run("remove", () => links.remove(device.slotIdHex))}
        />
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="device-fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
