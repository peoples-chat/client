// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/screens/PairRadio.tsx. Brian allowed taking the radio
// code from main (2026-12-03). White Noise has no radio. Layout: m-radio-pair: its Bluetooth scan (Nearby) on a phone
// (#1043, #1044), USB ports in its place on Windows and Linux, and on a Mac both, Nearby first (#1045).
// Pair a radio, reached from Radio: the radios nearby, and the USB ports a radio may be plugged into. Choosing one pairs
// the radio there (over Bluetooth, the phone or the Mac asks for its PIN), and Radio then shows it.
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useApp } from "../../app/context";
import { commandErrorOf, type RadioLinkView, type RadioPortView } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT, userFacingError } from "../../i18n";
import { Avatar, Button, Icon, ListRow, LoadingState, SectionHeading } from "../../ui";
import { contactsUse, nearbySubtitle, pairingLinks, pairsByUsbOnly } from "./rules";
import { useRadio } from "./useRadio";
import "./radio.css";

type Listed = Partial<Record<RadioLinkView, RadioPortView[]>>;

export function PairRadioPage() {
  const t = useT();
  const backend = useBackend();
  const { navigation } = useApp();
  const { scopeId, state, contacts } = useRadio();
  const { links, mac } = pairingLinks(state?.pairsBy ?? []);
  const linksKey = links.join();
  const [ports, setPorts] = useState<Listed>({});
  const [pairing, setPairing] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<RadioLinkView | "pair", string>>>({});

  /** What went wrong, in the Mac's words where the phone's would be wrong. */
  const problemText = useCallback(
    (failure: unknown) => {
      const error = commandErrorOf(failure);
      if (mac && error?.code === "RadioPairing" && error.problem === "noPermission") return t("errors.radio-no-permission-mac");
      if (mac && error?.code === "RadioPairing" && error.problem === "notBonded") return t("errors.radio-not-bonded-mac");
      return userFacingError(failure);
    },
    [mac, t],
  );

  // Each link on its own: on a Mac a Bluetooth scan takes seconds, or fails, while the USB ports are there at once.
  const look = useCallback(() => {
    if (scopeId === null || linksKey === "") return;
    setErrors({});
    setPorts({});
    for (const link of linksKey.split(",") as RadioLinkView[]) {
      void unwrap(backend.commands.radioPorts(scopeId, link)).then(
        (listed) => setPorts((before) => ({ ...before, [link]: listed })),
        (failure: unknown) => {
          setPorts((before) => ({ ...before, [link]: [] }));
          setErrors((before) => ({ ...before, [link]: problemText(failure) }));
        },
      );
    }
  }, [backend, scopeId, linksKey, problemText]);

  useEffect(() => {
    look();
  }, [look]);

  const pair = async (path: string) => {
    if (scopeId === null) return;
    setPairing(path);
    setErrors((before) => ({ ...before, pair: undefined }));
    try {
      await unwrap(backend.commands.pairRadio(scopeId, path));
      navigation.back();
    } catch (failure) {
      setErrors((before) => ({ ...before, pair: problemText(failure) }));
      setPairing(null);
    }
  };

  const used = contacts && contactsUse(contacts);
  const bluetoothOnly = links.length === 1 && links[0] === "bluetooth";
  const intro = mac ? "radio.pair-intro-mac" : bluetoothOnly ? "radio.pair-intro-bluetooth" : "radio.pair-intro";
  const nearby = ports.bluetooth;
  const shown = [...new Set([errors.pair, ...links.map((link) => errors[link])].filter(Boolean))];
  return (
    <div className="radio-pair" data-testid="radio-pair-page">
      <p className="radio-intro">{t(intro)}</p>
      {state?.radio && <p className="radio-intro">{t("radio.replaces", { name: state.radio.name })}</p>}
      {links.map((link) => (
        <PortList key={link} link={link} ports={ports[link]} pairing={pairing} onPair={(path) => void pair(path)}>
          {/* Under the radios nearby: only they ask for a PIN. */}
          {link === "bluetooth" && nearby !== undefined && nearby.length > 0 && (
            <p className="settings-hint" data-testid="radio-pair-pin">
              {t(mac ? "radio.pair-pin-mac" : "radio.pair-pin")}
            </p>
          )}
        </PortList>
      ))}
      <ListRow
        icon="search"
        label={t("radio.look-again")}
        disabled={pairing !== null}
        onClick={look}
        data-testid="radio-look-again"
      />
      {shown.length > 0 && (
        <p className="settings-error" role="alert" data-testid="radio-pair-error">
          {shown.join(" ")}
        </p>
      )}
      {pairsByUsbOnly(links) && (
        <p className="settings-hint" data-testid="radio-usb-only">
          {t("radio.usb-only")}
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

/** One link's list: the radios nearby over Bluetooth (m-radio-pair's Nearby), or the USB ports. */
function PortList({
  link,
  ports,
  pairing,
  onPair,
  children,
}: {
  link: RadioLinkView;
  ports: RadioPortView[] | undefined;
  pairing: string | null;
  onPair: (path: string) => void;
  children?: ReactNode;
}) {
  const t = useT();
  const bluetooth = link === "bluetooth";
  const subtitle = (port: RadioPortView) => {
    if (pairing === port.path) return t("radio.pairing");
    if (port.link === "bluetooth") return nearbySubtitle(port.signalDbm, t);
    return port.description ? port.path : undefined;
  };
  return (
    <section data-testid={`radio-ports-${link}`}>
      <SectionHeading>{t(bluetooth ? "radio.nearby" : "radio.ports")}</SectionHeading>
      {ports === undefined ? (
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
                onClick={() => onPair(port.path)}
                data-testid="radio-pair-port"
              >
                {t("radio.pair-port")}
              </Button>
            }
            data-testid="radio-port"
          />
        ))
      )}
      {children}
    </section>
  );
}
