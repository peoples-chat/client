// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#487). White Noise has no radio. Layout: the radio boards' cards and rows (m-radio, m-radio-pair,
// d-radio): the warning card for what is outside the law, the radio card's details for the two sets of settings.
// The check of the paired radio's settings (#486): the sheet that offers the suggested settings after pairing and from
// This radio, with "Use these settings" and "Keep mine"; the Settings row, the quiet notice when the contacts moved,
// and the country they are checked for, on This radio.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApplyOutcomeView, RadioSettingsCheckView, RadioSettingsView, RadioView } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLanguage, useT } from "../../i18n";
import { Button, Icon, ListRow, RadioGroup, Sheet, Spinner } from "../../ui";
import {
  chooseCountry,
  contactsMoved,
  countryName,
  dbm,
  isIllegal,
  legalText,
  listedCountries,
  markSeen,
  outcomeText,
  powerText,
  presetLabel,
  presetValues,
  type RadioCountry,
  settingsRow,
  useRadioCountry,
  useSeenSuggestion,
  whyText,
} from "./settingsCheck";
import "./radio.css";

/** The check for `country`, read again whenever `version` changes (a `radio` change: the radio or the contacts). */
export function useSettingsCheck(scopeId: string | null, country: string | null, version: unknown) {
  const backend = useBackend();
  const [result, setResult] = useState<{ key: string; check: RadioSettingsCheckView | null; failed: boolean } | null>(
    null,
  );
  const key = `${scopeId}:${country}`;
  useEffect(() => {
    if (scopeId === null) return;
    let current = true;
    unwrap(backend.commands.radioSettingsCheck(scopeId, country)).then(
      (check) => current && setResult({ key, check, failed: false }),
      () => current && setResult((last) => ({ key, check: last?.key === key ? last.check : null, failed: true })),
    );
    return () => {
      current = false;
    };
  }, [backend, scopeId, country, key, version]);
  return result?.key === key ? result : null;
}

/** The name of the country checked for: the core's, in the app's language, else the code's. */
function useCountryName(check: RadioSettingsCheckView | null, country: RadioCountry): string | null {
  const { locale } = useLanguage();
  const code = check?.country?.code ?? country.code;
  return code ? countryName(code, locale) : null;
}

/** "Checked for Denmark, from this device's region." with the way to choose another. */
function CountryLine({ name, country, onChange }: { name: string | null; country: RadioCountry; onChange: () => void }) {
  const t = useT();
  const line = !name
    ? t("radio.country-line-none")
    : t(country.chosen ? "radio.country-line-chosen" : "radio.country-line", { country: name });
  return (
    <div className="radio-settings-country">
      <p className="settings-hint" data-testid="radio-settings-country">
        {line}
      </p>
      <Button size="compact" emphasis="text" onClick={onChange} data-testid="radio-settings-country-change">
        {t("radio.country-change")}
      </Button>
    </div>
  );
}

/** Values and power of one side of the comparison. */
function SettingsValues({
  name,
  settings,
  testId,
}: {
  name: string | null | undefined;
  settings: RadioSettingsView;
  testId: string;
}) {
  const t = useT();
  return (
    <dd data-testid={testId}>
      <span className="radio-settings-name">{presetLabel(name, settings, t)}</span>
      {name && <span className="radio-settings-values">{presetValues(settings, t)}</span>}
      <span className="radio-settings-values">{t("radio.settings-power", { power: dbm(settings.txPowerDbm) })}</span>
    </dd>
  );
}

type Phase = { kind: "offer" } | { kind: "applying" } | { kind: "done"; outcome: ApplyOutcomeView };

/**
 * What the radio is set to, what is suggested and why, with "Use these settings" and "Keep mine". Settings outside the
 * law come first and plainly; "Keep mine" stays, and says what it means. Applying shows progress, then the values read
 * back, or what went wrong and that nothing changed.
 */
export function RadioSettingsSheet({
  scopeId,
  radio,
  check: initial,
  onClose,
}: {
  scopeId: string;
  radio: Pick<RadioView, "publicKey">;
  check: RadioSettingsCheckView;
  onClose: () => void;
}) {
  const t = useT();
  const backend = useBackend();
  const country = useRadioCountry();
  const [choosing, setChoosing] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "offer" });
  // The sheet opens with the check for the country of then; another one chosen here is checked again.
  const [check, setCheck] = useState(initial);
  const openedFor = useRef(country.code);
  useEffect(() => {
    if (country.code === openedFor.current) return;
    openedFor.current = country.code;
    let current = true;
    void unwrap(backend.commands.radioSettingsCheck(scopeId, country.code)).then(
      (next) => current && next && setCheck(next),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [backend, scopeId, country.code]);

  const name = useCountryName(check, country) ?? "";
  const { suggestion } = check;
  const illegal = legalText(check, name, t);
  const offer = suggestion?.changes ? suggestion : null;

  const close = () => {
    markSeen(radio.publicKey, check.suggestion);
    onClose();
  };

  const apply = async () => {
    if (!offer) return;
    setPhase({ kind: "applying" });
    try {
      const outcome = await unwrap(backend.commands.applyRadioSettings(scopeId, check.country?.code ?? null, offer.settings));
      setPhase({ kind: "done", outcome });
    } catch {
      setPhase({ kind: "done", outcome: { kind: "failed", problem: "noAnswer" } });
    }
  };

  const applying = phase.kind === "applying";
  const done = phase.kind === "done" ? phase.outcome : null;
  const failure = done && outcomeText(done, name, t);

  return (
    <>
      <Sheet title={t("radio.settings-title")} onClose={close} dismissible={!applying} data-testid="radio-settings-sheet">
        <div className="radio-settings-check">
          {done?.kind === "applied" ? (
            <section data-testid="radio-settings-applied">
              <p className="radio-settings-lead" role="status">
                {t("radio.settings-applied")}
              </p>
              <dl className="radio-card-details radio-settings-compare">
                <div>
                  <dt>{t("radio.settings-yours")}</dt>
                  <SettingsValues name={offer?.presetName} settings={done.settings} testId="radio-settings-read-back" />
                </div>
              </dl>
              <div className="radio-settings-actions">
                <Button size="large" onClick={close} data-testid="radio-settings-done">
                  {t("radio.settings-done")}
                </Button>
              </div>
            </section>
          ) : (
            <>
              {illegal && (
                <p className="radio-warning radio-warning-illegal" role="note" data-testid="radio-settings-illegal">
                  <Icon name="info" size={20} />
                  <span>{illegal}</span>
                </p>
              )}
              <dl className="radio-card-details radio-settings-compare">
                <div>
                  <dt>{t("radio.settings-yours")}</dt>
                  <SettingsValues name={check.currentName} settings={check.current} testId="radio-settings-current" />
                </div>
                {offer && (
                  <div>
                    <dt>{t("radio.settings-suggested")}</dt>
                    <SettingsValues name={offer.presetName} settings={offer.settings} testId="radio-settings-suggested" />
                  </div>
                )}
              </dl>
              {offer && (
                <>
                  <p className="radio-settings-why" data-testid="radio-settings-why">
                    {whyText(offer, name, t)}
                  </p>
                  <p className="settings-hint" data-testid="radio-settings-power">
                    {powerText(offer, t)}
                  </p>
                </>
              )}
              <CountryLine name={name || null} country={country} onChange={() => setChoosing(true)} />
              {applying && (
                <p className="radio-settings-progress" role="status" data-testid="radio-settings-applying">
                  <Spinner size={18} />
                  <span>{t("radio.settings-applying")}</span>
                </p>
              )}
              {failure && (
                <p className="settings-error" role="alert" data-testid="radio-settings-failed">
                  {failure}
                </p>
              )}
              <div className="radio-settings-actions">
                {offer && (
                  <Button
                    size="large"
                    loading={applying}
                    onClick={() => void apply()}
                    data-testid="radio-settings-use"
                  >
                    {t(failure ? "radio.settings-try-again" : "radio.settings-use")}
                  </Button>
                )}
                <Button size="large" emphasis="secondary" disabled={applying} onClick={close} data-testid="radio-settings-keep">
                  {t(failure ? "radio.settings-close" : "radio.settings-keep")}
                </Button>
                {!failure && (
                  <p className="settings-hint" data-testid="radio-settings-keep-hint">
                    {isIllegal(check.legal)
                      ? t("radio.settings-keep-illegal-hint", { country: name })
                      : t("radio.settings-keep-hint")}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </Sheet>
      {choosing && <CountrySheet onClose={() => setChoosing(false)} />}
    </>
  );
}

/** The country to check for: the device's region, or one of the app's list. */
export function CountrySheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { locale } = useLanguage();
  const country = useRadioCountry();
  const sorted = [...listedCountries]
    .map((code) => ({ code, name: countryName(code, locale) }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
  const options = [
    {
      value: "device",
      label: country.device
        ? t("radio.country-device", { country: countryName(country.device, locale) })
        : t("radio.country-device-none"),
      "data-testid": "radio-country-device",
    },
    ...sorted.map(({ code, name }) => ({ value: code, label: name, "data-testid": `radio-country-${code}` })),
  ];
  return (
    <Sheet title={t("radio.country-title")} onClose={onClose} data-testid="radio-country-sheet">
      <p className="radio-intro">{t("radio.country-intro")}</p>
      <RadioGroup
        label={t("radio.country-title")}
        value={country.chosen ? (country.code ?? "device") : "device"}
        options={options}
        onChange={(value) => chooseCountry(value === "device" ? null : value)}
        onPick={onClose}
      />
    </Sheet>
  );
}

/**
 * This radio's part (#487): the Settings row with Review, the quiet notice when most contacts moved to another preset
 * since the last look, and the country the check is for.
 */
export function SettingsCheckSection({ scopeId, radio, version }: { scopeId: string; radio: RadioView; version: unknown }) {
  const t = useT();
  const country = useRadioCountry();
  const result = useSettingsCheck(scopeId, country.code, version);
  const check = result?.check ?? null;
  const seen = useSeenSuggestion(radio.publicKey);
  const [reviewing, setReviewing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const name = useCountryName(check, country);

  // What is seen here the first time is the baseline: only a later move of the contacts is told.
  const suggestion = check?.suggestion;
  useEffect(() => {
    if (suggestion && (seen === null || !suggestion.changes)) markSeen(radio.publicKey, suggestion);
  }, [suggestion, seen, radio.publicKey]);

  const dismiss = useCallback(() => markSeen(radio.publicKey, suggestion), [radio.publicKey, suggestion]);

  const row = check && settingsRow(check, name, t);
  const moved = check !== null && contactsMoved(check, seen);
  return (
    <section aria-label={t("radio.settings-title")} className="radio-settings-section" data-testid="this-radio-settings">
      {moved && suggestion && (
        <div className="radio-warning radio-settings-moved" role="note" data-testid="radio-settings-moved">
          <Icon name="info" size={20} />
          <div>
            <p>{t("radio.settings-moved", { preset: presetLabel(suggestion.presetName, suggestion.settings, t) })}</p>
            <div className="radio-settings-moved-actions">
              <Button size="compact" emphasis="text" onClick={() => setReviewing(true)} data-testid="radio-settings-moved-review">
                {t("radio.settings-review")}
              </Button>
              <Button size="compact" emphasis="text" onClick={dismiss} data-testid="radio-settings-moved-dismiss">
                {t("radio.settings-moved-dismiss")}
              </Button>
            </div>
          </div>
        </div>
      )}
      {check === null ? (
        result?.failed ? (
          <p className="settings-error" data-testid="radio-settings-check-failed">
            {t("radio.settings-could-not-check")}
          </p>
        ) : result ? null : (
          <ListRow icon="sliders" iconTone="radio" label={t("radio.settings-row")} subtitle={<Spinner size={14} />} />
        )
      ) : (
        row && (
          <ListRow
            icon="sliders"
            iconTone="radio"
            danger={row.state === "illegal"}
            label={t("radio.settings-row")}
            subtitle={<span data-testid="radio-settings-row-text">{row.text}</span>}
            trailing={
              row.state !== "fine" && (
                <Button
                  size="compact"
                  emphasis="secondary"
                  onClick={() => setReviewing(true)}
                  data-testid="radio-settings-review"
                >
                  {t("radio.settings-review")}
                </Button>
              )
            }
            data-testid="radio-settings-row"
          />
        )
      )}
      {check && isIllegal(check.legal) && (
        <p className="settings-hint" data-testid="radio-settings-row-legal">
          {legalText(check, name ?? "", t)}
        </p>
      )}
      <ListRow
        icon="globe"
        label={t("radio.country")}
        value={<span data-testid="radio-country-value">{name ?? t("radio.country-none")}</span>}
        subtitle={t(country.chosen ? "radio.country-chosen" : "radio.country-assumed")}
        chevron
        onClick={() => setChoosing(true)}
        data-testid="radio-country-row"
      />
      {reviewing && check && (
        <RadioSettingsSheet scopeId={scopeId} radio={radio} check={check} onClose={() => setReviewing(false)} />
      )}
      {choosing && <CountrySheet onClose={() => setChoosing(false)} />}
    </section>
  );
}
