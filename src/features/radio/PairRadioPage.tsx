// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/screens/PairRadio.tsx. Brian allowed taking the radio
// code from main (2026-12-03). White Noise has no radio. Layout: m-radio-pair, with USB ports in place of its Bluetooth
// scan, which comes later (P21).
// Pair a radio, reached from Radio: the USB ports a radio may be plugged into. Choosing one pairs the radio there, and
// Radio then shows it.
import { useCallback, useEffect, useState } from "react";
import { useApp } from "../../app/context";
import type { RadioPortView } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT, userFacingError } from "../../i18n";
import { Avatar, Button, Icon, ListRow, LoadingState, SectionHeading } from "../../ui";
import { contactsUse } from "./rules";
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
  return (
    <div className="radio-pair" data-testid="radio-pair-page">
      <p className="radio-intro">{t("radio.pair-intro")}</p>
      {state?.radio && <p className="radio-intro">{t("radio.replaces", { name: state.radio.name })}</p>}
      <SectionHeading>{t("radio.ports")}</SectionHeading>
      {ports === null ? (
        <LoadingState label={t("radio.looking-for-ports")} />
      ) : ports.length === 0 ? (
        <ListRow icon="info" label={t("radio.no-ports")} subtitle={t("radio.no-ports-hint")} data-testid="radio-no-ports" />
      ) : (
        ports.map((port) => (
          <ListRow
            key={port.path}
            avatar={<Avatar name={port.path} tone="honey" icon="radio" />}
            label={port.description ?? port.path}
            subtitle={pairing === port.path ? t("radio.pairing") : port.description ? port.path : undefined}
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
