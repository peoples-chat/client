// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no radio. Opened by the chevron of the radio card on m-radio and d-radio (#1071); the design draws the
// chevron but not the page, so its rows are the radio card's (`radio-card-details`). The Forget row and its dialog came
// here from RadioPage.tsx, which adapted them from the earlier peoples.chat client (origin/main):
// src/screens/RadioSettings.tsx. Brian allowed taking the radio code from main (2026-12-03).
// This radio: model, firmware, battery, link and port, and the hour's airtime, all read-only; the check of its
// settings, where they can be changed on request (#487, RadioSettingsCheck.tsx); and Forget.
import { useState } from "react";
import { useApp } from "../../app/context";
import type { RadioState, RadioView } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { ConfirmDialog, Icon, ListRow, LoadingState, SectionHeading, toasts } from "../../ui";
import { radioLogPageId } from "./RadioLog";
import { SettingsCheckSection } from "./RadioSettingsCheck";
import { airtimeRows, batteryText, connectionKey } from "./rules";
import { useRadio } from "./useRadio";
import "./radio.css";

export const thisRadioPageId = "radio-this";
/** Where This radio is opened from, and where Forget leads back to. */
const radioPageId = "radio";

export function ThisRadioPage() {
  const t = useT();
  const { scopeId, state, error } = useRadio();
  if (state === null) {
    return error ? <p className="settings-error">{userFacingError(error)}</p> : <LoadingState />;
  }
  const { radio } = state;
  return (
    <div className="radio-settings" data-testid="this-radio">
      {radio ? (
        <>
          <About radio={radio} />
          {scopeId !== null && <SettingsCheckSection scopeId={scopeId} radio={radio} version={state} />}
          <Airtime state={state} />
          <p className="settings-hint" data-testid="this-radio-read-only">
            {t("radio.this-read-only")}
          </p>
          {scopeId !== null && <Forget radio={radio} scopeId={scopeId} />}
        </>
      ) : (
        <p className="settings-hint" data-testid="this-radio-none">
          {t("radio.no-radio")}
        </p>
      )}
      <Advanced />
    </div>
  );
}

/** Advanced (#498): the radio log, which tells what happened on the link, also when no radio is paired. */
function Advanced() {
  const t = useT();
  const { navigation } = useApp();
  return (
    <section aria-labelledby="this-radio-advanced" data-testid="this-radio-advanced">
      <SectionHeading id="this-radio-advanced">{t("accountSettings.advanced")}</SectionHeading>
      <ListRow
        icon="file"
        label={t("radio.log-title")}
        chevron
        data-testid="this-radio-log"
        onClick={() => navigation.select(radioLogPageId, thisRadioPageId)}
      />
    </section>
  );
}

function About({ radio }: { radio: RadioView }) {
  const t = useT();
  const { locale } = useLanguage();
  const usb = radio.link === "usb";
  return (
    <section className="radio-card" aria-labelledby="this-radio-name" data-testid="this-radio-card">
      <div className="radio-card-top">
        <span className="radio-card-icon" aria-hidden="true">
          <Icon name="radio" size={22} />
        </span>
        <span className="radio-card-text">
          <span id="this-radio-name" className="radio-card-name">
            {radio.name}
          </span>
          <span className="radio-card-status" data-testid="this-radio-connection">
            {t(connectionKey(radio))}
          </span>
        </span>
      </div>
      <dl className="radio-card-details">
        <div>
          <dt>{t("radio.model")}</dt>
          <dd data-testid="this-radio-model">{radio.model || t("radio.not-known")}</dd>
        </div>
        <div>
          <dt>{t("radio.firmware")}</dt>
          <dd data-testid="this-radio-firmware">{radio.firmware || t("radio.not-known")}</dd>
        </div>
        <div>
          <dt>{t("radio.battery")}</dt>
          <dd data-testid="this-radio-battery">{batteryText(radio, locale, t)}</dd>
        </div>
        {radio.link && (
          <div>
            <dt>{t("radio.link")}</dt>
            <dd data-testid="this-radio-link">{t(usb ? "radio.link-usb" : "radio.link-bluetooth")}</dd>
          </div>
        )}
        {usb && radio.port && (
          <div>
            <dt>{t("radio.port")}</dt>
            <dd data-testid="this-radio-port">{radio.port}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}

function Airtime({ state }: { state: RadioState }) {
  const t = useT();
  const { locale } = useLanguage();
  const { used, cap, percent, freesAt } = airtimeRows(state.airtime, locale);
  return (
    <section aria-labelledby="this-radio-airtime" data-testid="this-radio-airtime">
      <SectionHeading id="this-radio-airtime">{t("radio.airtime")}</SectionHeading>
      <div className="radio-mesh-row">
        <span
          className="radio-mesh-bar"
          role="meter"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label={t("radio.airtime-label", { used, cap })}
        >
          <span
            className={state.airtime.left ? "radio-mesh-fill radio-mesh-fill-main" : "radio-mesh-fill radio-airtime-full"}
            style={{ width: `${percent}%` }}
          />
        </span>
      </div>
      <dl className="radio-facts">
        <div>
          <dt>{t("radio.airtime-used")}</dt>
          <dd data-testid="this-radio-airtime-used">{t("radio.airtime-used-value", { used, cap })}</dd>
        </div>
        {freesAt && (
          <div>
            <dt>{t("radio.airtime-frees")}</dt>
            <dd data-testid="this-radio-airtime-frees">{t("radio.airtime-frees-value", { time: freesAt })}</dd>
          </div>
        )}
      </dl>
      <p className="settings-hint" data-testid="this-radio-airtime-hint">
        {t("radio.airtime-hint", { cap })}
      </p>
    </section>
  );
}

function Forget({ radio, scopeId }: { radio: RadioView; scopeId: string }) {
  const t = useT();
  const backend = useBackend();
  const { navigation } = useApp();
  const [forgetting, setForgetting] = useState(false);
  const [busy, setBusy] = useState(false);

  const forget = async () => {
    setBusy(true);
    try {
      await unwrap(backend.commands.forgetRadio(scopeId));
      setForgetting(false);
      // Nothing is left to show here: back to Radio, which offers pairing.
      navigation.select(radioPageId);
    } catch (error) {
      toasts.error({ title: t("radio.forget"), message: userFacingError(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ListRow
        icon="trash"
        danger
        label={t("radio.forget")}
        disabled={busy}
        data-testid="radio-forget"
        onClick={() => setForgetting(true)}
      />
      {forgetting && (
        <ConfirmDialog
          title={t("radio.forget-title", { name: radio.name })}
          message={t("radio.forget-text")}
          action={{ label: t("radio.forget-confirm"), destructive: true, disabled: busy }}
          onConfirm={() => void forget()}
          onClose={() => setForgetting(false)}
          data-testid="radio-forget-dialog"
        />
      )}
    </>
  );
}
