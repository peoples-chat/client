// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/screens/RadioSettings.tsx. Brian allowed taking the radio
// code from main (2026-12-03). White Noise has no radio. Layout: m-radio and d-radio.
// The Radio settings: the paired radio with its connection and preset, whose card opens This radio (#1071, where Forget
// is), the warning for another preset, pairing another, how many contacts have a radio on each mesh, and whose radio was
// heard lately, with the hops of the route to it (#1070). On Windows and Linux they say that radios pair over USB there
// (#1045). Before pairing the page is short (UI spec U23, #427): two sentences, "Pair a radio", and the USB line where it
// applies, since pairing fails without it; the rest shows once a radio is paired. Right after pairing, the sheet that
// offers the suggested settings (#487).
import { useCallback } from "react";
import { useApp, useNavigation } from "../../app/context";
import type { RadioContactsView, RadioState, RadioView } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLoad } from "../../backend/hooks";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { Avatar, Icon, ListRow, LoadingState, SectionHeading } from "../../ui";
import { npubOf } from "../conversation/messages/bech32";
import { personLines, usableName } from "../people/identity";
import { nicknameOf, useNicknames } from "../profile/nicknames";
import { relativeText } from "../settings/system/rules";
import { radioPrivacyPageId } from "./RadioPrivacy";
import { RadioSettingsSheet } from "./RadioSettingsCheck";
import { connectionKey, heardText, meshRows, pairsByUsbOnly, presetText } from "./rules";
import { offerAfterPairing, usePairingOffer } from "./settingsCheck";
import { thisRadioPageId } from "./ThisRadio";
import { useRadio } from "./useRadio";
import "./radio.css";

export const radioPageId = "radio";
export const pairRadioPageId = "radio-pair";

export function RadioPage() {
  const t = useT();
  const { scopeId, state, contacts, error } = useRadio();
  if (state === null) {
    return error ? <p className="settings-error">{userFacingError(error)}</p> : <LoadingState />;
  }
  const usbOnly = pairsByUsbOnly(state.pairsBy) && (
    <p className="settings-hint" data-testid="radio-usb-only">
      {t("radio.usb-only")}
    </p>
  );
  if (!state.radio) {
    return (
      <div className="radio-settings" data-testid="radio-settings">
        <section className="radio-card radio-intro" data-testid="radio-intro">
          <span className="radio-card-icon" aria-hidden="true">
            <Icon name="radio" size={22} />
          </span>
          <p>
            {t("radio.no-radio-hint")} {t("radio.intro-more")}
          </p>
        </section>
        {scopeId !== null && state.canPair && <PairRow state={state} />}
        {usbOnly}
      </div>
    );
  }
  return (
    <div className="radio-settings" data-testid="radio-settings">
      <RadioCard state={state} />
      {state.radio && !state.radio.expectedPreset && (
        <p className="radio-warning" role="note" data-testid="radio-preset-warning">
          <Icon name="info" size={20} />
          <span>{t("radio.preset-warning")}</span>
        </p>
      )}
      {scopeId !== null && <Actions state={state} />}
      {usbOnly}
      <p className="settings-hint" data-testid="radio-changes">
        {t("radio.changes")}
      </p>
      {contacts && <ByMesh contacts={contacts} />}
      {contacts && <Heard contacts={contacts} />}
      <PairingOffer scopeId={scopeId} radio={state.radio} />
    </div>
  );
}

/** After pairing, the suggested settings where they differ from the radio's, or the radio's are outside the law (#487). */
function PairingOffer({ scopeId, radio }: { scopeId: string | null; radio: RadioView }) {
  const offer = usePairingOffer();
  if (!offer || offer.scopeId !== scopeId) return null;
  return (
    <RadioSettingsSheet
      scopeId={offer.scopeId}
      radio={radio}
      check={offer.check}
      onClose={() => offerAfterPairing(null)}
    />
  );
}

function RadioCard({ state }: { state: RadioState }) {
  const t = useT();
  const { navigation } = useApp();
  const { items } = useNavigation();
  const { radio } = state;
  const top = (
    <>
      <span className="radio-card-icon" aria-hidden="true">
        <Icon name="radio" size={22} />
      </span>
      <span className="radio-card-text">
        <span id="radio-name" className="radio-card-name" data-testid="radio-name">
          {radio ? radio.name : t("radio.no-radio")}
        </span>
        <span className="radio-card-status" data-testid="radio-connection">
          {radio ? t(connectionKey(radio)) : t("radio.no-radio-hint")}
        </span>
      </span>
    </>
  );
  return (
    <section className="radio-card" aria-labelledby="radio-name" data-testid="radio-card">
      {radio ? (
        // m-radio's chevron: the paired radio's own page (#1071).
        <button
          type="button"
          className="radio-card-top"
          aria-label={t("radio.this-open", { name: radio.name })}
          data-testid="radio-card-open"
          onClick={() => navigation.select(thisRadioPageId, items.settings)}
        >
          {top}
          <span className="radio-card-chevron" aria-hidden="true">
            <Icon name="chevron-right" size={18} />
          </span>
        </button>
      ) : (
        <div className="radio-card-top">{top}</div>
      )}
      {radio && (
        <dl className="radio-card-details">
          <div>
            <dt>{t("radio.preset")}</dt>
            <dd data-testid="radio-preset">{presetText(radio, t)}</dd>
          </div>
          <div>
            <dt>{t("radio.shared-with")}</dt>
            <dd data-testid="radio-shared-with">{t(state.sharing ? "radio.shared-direct" : "radio.shared-nobody")}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}

function PairRow({ state }: { state: RadioState }) {
  const t = useT();
  const { navigation } = useApp();
  const { items } = useNavigation();
  return (
    <ListRow
      icon="plus"
      iconTone="accent"
      label={t(state.radio ? "radio.pair-another" : "radio.pair")}
      chevron
      data-testid="radio-pair"
      onClick={() => navigation.select(pairRadioPageId, items.settings)}
    />
  );
}

/** Forget is on This radio (#1071), behind the card's chevron. */
function Actions({ state }: { state: RadioState }) {
  const t = useT();
  const { navigation } = useApp();
  const { items } = useNavigation();

  return (
    <>
      {state.canPair && <PairRow state={state} />}
      <ListRow
        icon="eye"
        label={t("radio.privacy-title")}
        chevron
        data-testid="radio-privacy-row"
        onClick={() => navigation.select(radioPrivacyPageId, items.settings)}
      />
    </>
  );
}

function ByMesh({ contacts }: { contacts: RadioContactsView }) {
  const t = useT();
  const total = contacts.directContacts;
  return (
    <section aria-labelledby="radio-by-mesh" data-testid="radio-by-mesh">
      <SectionHeading id="radio-by-mesh">{t("radio.by-mesh")}</SectionHeading>
      {meshRows(contacts).map(({ mesh, label, count, percent }) => (
        <div key={mesh} className="radio-mesh-row" data-testid={`radio-mesh-${mesh}`}>
          <span className="radio-mesh-name">{t(label)}</span>
          <span className="radio-mesh-bar" aria-hidden="true">
            <span className={mesh === "meshcore" ? "radio-mesh-fill radio-mesh-fill-main" : "radio-mesh-fill"} style={{ width: `${percent}%` }} />
          </span>
          <span className="radio-mesh-count" aria-label={t("radio.mesh-count", { count, total })}>
            {count}
          </span>
        </div>
      ))}
    </section>
  );
}

/** The names this device knows, without the network. */
function useNames(ids: readonly string[]) {
  const { commands } = useBackend();
  const key = [...new Set(ids)].slice(0, 100).join();
  const { state } = useLoad(
    useCallback(async () => {
      if (key === "") return new Map<string, string | null>();
      const identities = await unwrap(commands.cachedIdentities(key.split(",")));
      return new Map(identities.map(({ requestedId, resolvedName }) => [requestedId, usableName(resolvedName)]));
    }, [commands, key]),
  );
  useNicknames();
  const known = state.status === "ready" ? state.data : null;
  return (accountIdHex: string) => nicknameOf(accountIdHex) ?? known?.get(accountIdHex) ?? null;
}

function Heard({ contacts }: { contacts: RadioContactsView }) {
  const t = useT();
  const { locale } = useLanguage();
  const nameOf = useNames(contacts.heard.map(({ accountIdHex }) => accountIdHex));
  const now = new Date();
  return (
    <section aria-labelledby="radio-heard" data-testid="radio-heard">
      <SectionHeading id="radio-heard">{t("radio.heard")}</SectionHeading>
      {contacts.heard.length === 0 ? (
        <p className="settings-hint">{t("radio.heard-none")}</p>
      ) : (
        contacts.heard.map(({ accountIdHex, atMs, hops }) => {
          const name = personLines(nameOf(accountIdHex), npubOf(accountIdHex)).title;
          return (
            <ListRow
              key={accountIdHex}
              avatar={<Avatar name={name} publicKey={accountIdHex} />}
              label={name}
              subtitle={heardText(relativeText(new Date(Number(atMs)), now, locale), hops, t)}
              trailing={
                <span className="radio-heard-mark">
                  <Icon name="radio" size={16} label={t("radio.reachable")} />
                </span>
              }
              data-testid="radio-heard-row"
            />
          );
        })
      )}
    </section>
  );
}
