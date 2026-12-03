// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/DiagnosticsAndImprovementsView.swift (the sharing
// switch), DeviceDiagnosticsConsent.swift and DiagnosticsSharingDetailsView.swift. No design: the component set's rows.
// The device's answer to "may usage and diagnostics be shared". MDK keeps the only receipt; this app has no destination for
// them (docs/safety.md), which the page says once the answer is yes.
import { useCallback, useEffect, useRef, useState } from "react";
import type { UsageDiagnosticsSettings, UsageDiagnosticsStatus } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useT } from "../../../i18n";
import { LoadingState, Sheet, SwitchRow } from "../../../ui";
import { consentExplanation, unavailableSharing } from "./rules";
import { Footer, RetryRow } from "./Subpage";
import "./system.css";

export interface DiagnosticsSnapshot {
  settings: UsageDiagnosticsSettings;
  status: UsageDiagnosticsStatus;
}

/** The device's answer and what the exporters do, read together, as DeviceDiagnosticsConsent does. */
export function useDiagnostics() {
  const { commands } = useBackend();
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"load" | "save" | null>(null);
  const generation = useRef(0);

  const read = useCallback(
    async (): Promise<DiagnosticsSnapshot> => ({
      settings: await unwrap(commands.usageDiagnosticsSettings()),
      status: await unwrap(commands.usageDiagnosticsStatus()),
    }),
    [commands],
  );

  const reload = useCallback(async () => {
    generation.current += 1;
    const mine = generation.current;
    setLoading(true);
    try {
      const result = await read();
      if (generation.current !== mine) return;
      setSnapshot(result);
      setError(null);
    } catch {
      if (generation.current !== mine) return;
      setSnapshot(null);
      setError("load");
    } finally {
      if (generation.current === mine) setLoading(false);
    }
  }, [read]);

  useEffect(() => {
    void reload();
    return () => {
      generation.current += 1;
    };
  }, [reload]);

  const available = snapshot !== null && !loading && !saving;

  async function setUsage(enabled: boolean) {
    if (!available) return;
    generation.current += 1;
    const mine = generation.current;
    setSaving(true);
    setError(null);
    try {
      await unwrap(commands.setUsageDiagnosticsConsent(enabled));
      const result = await read();
      if (generation.current === mine) setSnapshot(result);
    } catch {
      // A failed save turns sharing off in MDK: the old answer must not show as the new one saved.
      if (generation.current === mine) {
        setSnapshot(null);
        setError("save");
      }
    } finally {
      if (generation.current === mine) setSaving(false);
    }
  }

  return { snapshot, loading, saving, error, available, reload, setUsage };
}

export function DiagnosticsPage() {
  const t = useT();
  const { snapshot, loading, saving, error, available, reload, setUsage } = useDiagnostics();
  const [details, setDetails] = useState(false);
  const granted = snapshot?.settings.decision === "granted";
  const notice = granted && snapshot ? unavailableSharing(snapshot.status) : null;
  const explanation = snapshot ? consentExplanation(snapshot.settings) : null;

  if (loading && snapshot === null && error === null) return <LoadingState />;
  return (
    <div className="system-page" data-testid="diagnostics" aria-busy={loading || saving}>
      <SwitchRow
        icon="activity"
        label={t("systemSettings.share-usage")}
        subtitle={t("systemSettings.share-usage-hint")}
        checked={granted}
        disabled={!available}
        data-testid="share-usage"
        onChange={(enabled) => void setUsage(enabled)}
      />
      {notice && (
        <p className="system-notice" data-testid="sharing-unavailable">
          {t(notice)}
        </p>
      )}
      {explanation && <Footer>{t(explanation)}</Footer>}
      <Footer>
        {t("systemSettings.applies-to-all")}{" "}
        <button type="button" className="system-link" data-testid="whats-shared" onClick={() => setDetails(true)}>
          {t("systemSettings.whats-shared")}
        </button>
      </Footer>
      {error !== null && (
        <RetryRow
          message={t(error === "load" ? "systemSettings.could-not-load-sharing" : "systemSettings.could-not-save-sharing")}
          label={t("systemSettings.retry")}
          onRetry={() => void reload()}
        />
      )}
      {details && (
        <Sheet title={t("systemSettings.whats-shared")} onClose={() => setDetails(false)} data-testid="sharing-details">
          <div className="system-details">
            <h3>{t("systemSettings.usage-and-telemetry")}</h3>
            <p>{t("systemSettings.usage-and-telemetry-text")}</p>
            <h3>{t("systemSettings.turning-off")}</h3>
            <p>{t("systemSettings.turning-off-text")}</p>
          </div>
        </Sheet>
      )}
    </div>
  );
}
