// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/screens/PairRadio.tsx. Brian allowed taking the radio
// code from main (2026-12-03). White Noise has no radio. Layout: m-radio-pair: its Bluetooth scan (Nearby) on an Android
// phone (#1043), USB ports in its place on a computer.
// Pair a radio, reached from Radio: the radios nearby, or the USB ports a radio may be plugged into. Choosing one pairs
// the radio there (over Bluetooth, the phone asks for its PIN), and Radio then shows it.
import { useCallback, useEffect, useState } from "react";
import { useApp } from "../../app/context";
import type { RadioPortView } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT, userFacingError } from "../../i18n";
import { Avatar, Button, Icon, ListRow, LoadingState, SectionHeading } from "../../ui";
import { contactsUse, nearbySubtitle } from "./rules";
import { useRadio } from "./useRadio";
import "./radio.css";

export function PairRadioPage() {
  const t = useT();
  const backend = useBackend();
  const { navigation } = useApp();
  const { scopeId, state, contacts } = useRadio();
  const [ports, setPorts] = useState<RadioPortView[] | null>(null);
  const [pairing, setPairing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const look = useCallback(async () => {
    if (scopeId === null) return;
    setError(null);
    try {
      setPorts(await unwrap(backend.commands.radioPorts(scopeId)));
    } catch (failure) {
      setPorts([]);
      setError(userFacingError(failure));
    }
  }, [backend, scopeId]);

  useEffect(() => {
    void look();
  }, [look]);

  const pair = async (path: string) => {
    if (scopeId === null) return;
    setPairing(path);
    setError(null);
    try {
      await unwrap(backend.commands.pairRadio(scopeId, path));
      navigation.back();
    } catch (failure) {
      setError(userFacingError(failure));
      setPairing(null);
    }
  };

  const used = contacts && contactsUse(contacts);
  // An Android phone finds radios over Bluetooth (m-radio-pair's Nearby); a computer lists its USB ports.
  const bluetooth = state?.pairsBy === "bluetooth" || ports?.some((port) => port.link === "bluetooth") === true;
  const subtitle = (port: RadioPortView) => {
    if (pairing === port.path) return t("radio.pairing");
    if (port.link === "bluetooth") return nearbySubtitle(port.signalDbm, t);
    return port.description ? port.path : undefined;
  };
  return (
    <div className="radio-pair" data-testid="radio-pair-page">
      <p className="radio-intro">{t(bluetooth ? "radio.pair-intro-bluetooth" : "radio.pair-intro")}</p>
      {state?.radio && <p className="radio-intro">{t("radio.replaces", { name: state.radio.name })}</p>}
      <SectionHeading>{t(bluetooth ? "radio.nearby" : "radio.ports")}</SectionHeading>
      {ports === null ? (
        <LoadingState label={t(bluetooth ? "radio.looking-for-radios" : "radio.looking-for-ports")} />
      ) : ports.length === 0 ? (
        <ListRow
          icon="info"
          label={t(bluetooth ? "radio.no-radios" : "radio.no-ports")}
          subtitle={t(bluetooth ? "radio.no-radios-hint" : "radio.no-ports-hint")}
          data-testid="radio-no-ports"
        />
      ) : (
        ports.map((port) => (
          <ListRow
            key={port.path}
            avatar={<Avatar name={port.path} tone="honey" icon="radio" />}
            label={port.description ?? port.path}
            subtitle={subtitle(port)}
            trailing={
              <Button
                size="compact"
                emphasis="secondary"
                disabled={pairing !== null}
                loading={pairing === port.path}
                onClick={() => void pair(port.path)}
                data-testid="radio-pair-port"
              >
                {t("radio.pair-port")}
              </Button>
            }
            data-testid="radio-port"
          />
        ))
      )}
      {bluetooth && ports !== null && ports.length > 0 && (
        <p className="settings-hint" data-testid="radio-pair-pin">
          {t("radio.pair-pin")}
        </p>
      )}
      <ListRow
        icon="search"
        label={t("radio.look-again")}
        disabled={pairing !== null}
        onClick={() => void look()}
        data-testid="radio-look-again"
      />
      {error && (
        <p className="settings-error" role="alert" data-testid="radio-pair-error">
          {error}
        </p>
      )}
      {used && (
        <div className="radio-contacts-use" data-testid="radio-contacts-use">
          <Icon name="radio" size={22} />
          <div>
            <p className="radio-contacts-use-title">{t("radio.contacts-use")}</p>
            <p>
              {t("radio.contacts-use-meshes", { meshcore: used.meshcore, meshtastic: used.meshtastic })}
              {used.expected && ` ${t("radio.contacts-use-preset")}`}
            </p>
          </div>
        </div>
      )}
      <p className="settings-hint" data-testid="radio-pair-changes">
        {t("radio.changes")}
      </p>
    </div>
  );
}
