// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/DeveloperToolsSettingsView.swift (the warning, the
// Developer Tools switch, Usage and diagnostics, Key Packages) and DeviceDiagnosticsConsent.swift (exporterSummary). The
// relay connections are relay_health, which the migration map lists for developer tools. No design: the component set's rows.
import { useCallback, useState } from "react";
import { useSession } from "../../../app/context";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useLoad } from "../../../backend/hooks";
import { useLanguage, useT, userFacingError } from "../../../i18n";
import { InfoCard, ListRow, SectionHeading, SwitchRow } from "../../../ui";
import { setCallsEnabled, useCallsEnabled } from "../../calls/enabled";
import { setWallEnabled, useWallEnabled } from "../../wall/enabled";
import { KeyPackages } from "./KeyPackages";
import { developerMode, exporterSummary, setDeveloperMode } from "./rules";
import { Scoped } from "./Scoped";
import { Footer, RetryRow, Subpage } from "./Subpage";
import "./system.css";

export function DeveloperPage() {
  const t = useT();
  const { activeAccountRef } = useSession();
  const [enabled, setEnabled] = useState(() => developerMode(activeAccountRef));
  const [keyPackages, setKeyPackages] = useState(false);
  // Another profile has its own choice.
  const [shownFor, setShownFor] = useState(activeAccountRef);
  if (shownFor !== activeAccountRef) {
    setShownFor(activeAccountRef);
    setEnabled(developerMode(activeAccountRef));
    setKeyPackages(false);
  }

  if (keyPackages && enabled) {
    return (
      <Subpage title={t("systemSettings.key-packages")} onBack={() => setKeyPackages(false)} data-testid="subpage-key-packages">
        <Scoped>{({ scopeId }) => <KeyPackages scopeId={scopeId} />}</Scoped>
      </Subpage>
    );
  }

  const toggle = (next: boolean) => {
    if (activeAccountRef === null) return;
    setDeveloperMode(activeAccountRef, next);
    setEnabled(developerMode(activeAccountRef));
  };

  return (
    <div className="system-page" data-testid="developer">
      <div className="system-card">
        <InfoCard icon="info" tone="warning" title={t("systemSettings.developer-warning")}>
          {t("systemSettings.developer-warning-text")}
        </InfoCard>
      </div>
      <SwitchRow
        icon="code"
        label={t("systemSettings.developer-mode")}
        checked={enabled}
        disabled={activeAccountRef === null}
        data-testid="developer-mode"
        onChange={toggle}
      />
      <Footer>{t("systemSettings.developer-mode-footer")}</Footer>
      <CallsSwitch />
      <WallSwitch />
      {enabled && (
        <>
          <UsageDiagnostics />
          <RelayHealth />
          <SectionHeading>{t("systemSettings.key-packages")}</SectionHeading>
          <ListRow
            icon="key"
            label={t("systemSettings.key-packages")}
            chevron
            data-testid="open-key-packages"
            onClick={() => setKeyPackages(true)}
          />
        </>
      )}
    </div>
  );
}

/**
 * Calls (experimental), #508: off on this device until turned on here, whether or not Developer tools are on, so that
 * the Calls section's button leads straight to it.
 */
function CallsSwitch() {
  const t = useT();
  const enabled = useCallsEnabled();
  return (
    <>
      <SwitchRow
        icon="phone"
        label={t("systemSettings.calls-experimental")}
        checked={enabled}
        data-testid="calls-experimental"
        onChange={setCallsEnabled}
      />
      <Footer>{t("systemSettings.calls-experimental-footer")}</Footer>
    </>
  );
}

/** Profile wall (experimental): off on this device until turned on here (docs/wall-plan.md). */
function WallSwitch() {
  const t = useT();
  const enabled = useWallEnabled();
  return (
    <>
      <SwitchRow
        icon="picture"
        label={t("systemSettings.wall-experimental")}
        checked={enabled}
        data-testid="wall-experimental"
        onChange={setWallEnabled}
      />
      <Footer>{t("systemSettings.wall-experimental-footer")}</Footer>
    </>
  );
}

/** What the exporters do: with no destination (#1021), "Not configured" and nothing sent. */
function UsageDiagnostics() {
  const t = useT();
  const { locale } = useLanguage();
  const { commands } = useBackend();
  const { state, reload } = useLoad(useCallback(() => unwrap(commands.usageDiagnosticsStatus()), [commands]));
  if (state.status !== "ready") return null;
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const status = state.data;
  return (
    <section aria-label={t("systemSettings.usage-diagnostics")} data-testid="usage-diagnostics">
      <SectionHeading>{t("systemSettings.usage-diagnostics")}</SectionHeading>
      <p className="system-text" data-testid="exporter-summary">
        {exporterSummary(status, t)}
      </p>
      <ListRow label={t("systemSettings.queued-events")} value={number(status.queuedEvents)} />
      <ListRow label={t("systemSettings.dropped-events")} value={number(status.droppedEvents)} />
      <ListRow label={t("systemSettings.accepted-batches")} value={number(status.acceptedBatches)} />
      <ListRow label={t("systemSettings.failed-batches")} value={number(status.failedBatches)} />
      <ListRow label={t("systemSettings.refresh")} data-testid="refresh-diagnostics" onClick={reload} />
    </section>
  );
}

function RelayHealth() {
  const t = useT();
  const { locale } = useLanguage();
  const { commands } = useBackend();
  const { state, reload } = useLoad(useCallback(() => unwrap(commands.relayHealth()), [commands]));
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  return (
    <section aria-label={t("systemSettings.relay-health")} data-testid="relay-health">
      <SectionHeading>{t("systemSettings.relay-health")}</SectionHeading>
      {state.status === "failed" ? (
        <RetryRow message={userFacingError(state.error)} label={t("systemSettings.retry")} onRetry={reload} />
      ) : state.status === "ready" ? (
        <>
          <ListRow label={t("systemSettings.relays-total")} value={number(state.data.totalRelays)} />
          <ListRow label={t("systemSettings.relays-connected")} value={number(state.data.connected)} />
          <ListRow label={t("systemSettings.relays-connecting")} value={number(state.data.connecting)} />
          <ListRow label={t("systemSettings.relays-disconnected")} value={number(state.data.disconnected)} />
          <ListRow label={t("systemSettings.relays-waiting")} value={number(state.data.initialized + state.data.pending)} />
          <ListRow label={t("systemSettings.refresh")} data-testid="refresh-relay-health" onClick={reload} />
        </>
      ) : null}
    </section>
  );
}
