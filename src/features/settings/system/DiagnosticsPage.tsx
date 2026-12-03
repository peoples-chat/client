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
import { consentExplanation, consentPending, unavailableSharing } from "./rules";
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

  /** False when the answer was not saved. */
  async function setUsage(enabled: boolean): Promise<boolean> {
    if (!available) return false;
    generation.current += 1;
    const mine = generation.current;
    setSaving(true);
    setError(null);
    try {
      await unwrap(commands.setUsageDiagnosticsConsent(enabled));
      const result = await read();
      if (generation.current !== mine) return false;
      setSnapshot(result);
      return true;
    } catch {
      // A failed save turns sharing off in MDK: the old answer must not show as the new one saved.
      if (generation.current === mine) {
        setSnapshot(null);
        setError("save");
      }
      return false;
    } finally {
      if (generation.current === mine) setSaving(false);
    }
  }

  /**
   * The question is closed: without an answer that is a "no" (DeviceDiagnosticsConsent.finishPrompt). False while it
   * cannot be, or when the "no" was not saved.
   */
  async function finishPrompt(): Promise<boolean> {
    if (!available || snapshot === null || error !== null) return false;
    if (consentPending(snapshot.settings)) return setUsage(false);
    return true;
  }

  return { snapshot, loading, saving, error, available, reload, setUsage, finishPrompt };
}

export type Diagnostics = ReturnType<typeof useDiagnostics>;

/** The switch, what this build cannot do, why it is asked again, and where to read what is shared: page and question alike. */
export function SharingChoices({
  diagnostics,
  locked = false,
  summary,
  onDetails,
}: {
  diagnostics: Diagnostics;
  /** While the question is being closed. */
  locked?: boolean;
  summary: string;
  onDetails: () => void;
}) {
  const t = useT();
  const { snapshot, available, setUsage } = diagnostics;
  const granted = snapshot?.settings.decision === "granted";
  const notice = granted && snapshot ? unavailableSharing(snapshot.status) : null;
  const explanation = snapshot ? consentExplanation(snapshot.settings) : null;
  return (
    <>
      <SwitchRow
        icon="activity"
        label={t("systemSettings.share-usage")}
        subtitle={t("systemSettings.share-usage-hint")}
        checked={granted}
        disabled={locked || !available}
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
        {summary}{" "}
        <button type="button" className="system-link" data-testid="whats-shared" onClick={onDetails}>
          {t("systemSettings.whats-shared")}
        </button>
      </Footer>
    </>
  );
}

/** What is shared, and what turning it off does. */
export function SharingDetails() {
  const t = useT();
  return (
    <div className="system-details">
      <h3>{t("systemSettings.usage-and-telemetry")}</h3>
      <p>{t("systemSettings.usage-and-telemetry-text")}</p>
      <h3>{t("systemSettings.turning-off")}</h3>
      <p>{t("systemSettings.turning-off-text")}</p>
    </div>
  );
}

export function DiagnosticsPage() {
  const t = useT();
  const diagnostics = useDiagnostics();
  const { snapshot, loading, saving, error, reload } = diagnostics;
  const [details, setDetails] = useState(false);

  if (loading && snapshot === null && error === null) return <LoadingState />;
  return (
    <div className="system-page" data-testid="diagnostics" aria-busy={loading || saving}>
      <SharingChoices
        diagnostics={diagnostics}
        summary={t("systemSettings.applies-to-all")}
        onDetails={() => setDetails(true)}
      />
      {error !== null && (
        <RetryRow
          message={t(error === "load" ? "systemSettings.could-not-load-sharing" : "systemSettings.could-not-save-sharing")}
          label={t("systemSettings.retry")}
          onRetry={() => void reload()}
        />
      )}
      {details && (
        <Sheet title={t("systemSettings.whats-shared")} onClose={() => setDetails(false)} data-testid="sharing-details">
          <SharingDetails />
        </Sheet>
      )}
    </div>
  );
}
