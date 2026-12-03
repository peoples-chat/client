// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/DiagnosticsConsentSheet.swift,
// DiagnosticsAndImprovementsView.swift (isPrompt), DiagnosticsSharingDetailsView.swift (DiagnosticsPromptToolbar) and
// DeviceDiagnosticsConsent.swift (canPresent, finishPrompt). No design: the component set's sheet and rows.
// "Help improve": asked once over the chats while the device has not answered. Sharing is off until the user turns it on,
// and closing the question in any way answers "no", saved before it goes.
import { useEffect, useState } from "react";
import { useNavigation, useSession } from "../../../app/context";
import { resolvePresentation } from "../../../app/session";
import { useT } from "../../../i18n";
import { Button, Sheet } from "../../../ui";
import { useDeviceLinks } from "../../devices/useDeviceLinks";
import { SharingChoices, SharingDetails, useDiagnostics } from "./DiagnosticsPage";
import { consentPending } from "./rules";
import { RetryRow } from "./Subpage";
import "./system.css";

/** Over the chats, when nothing else is shown over them: not during onboarding, a device's sheet or the unlinked notice. */
export function DiagnosticsQuestion() {
  const session = useSession();
  const { section } = useNavigation();
  const { state: links } = useDeviceLinks();
  /** Asked once a run: an answer that does not stick is not asked for again until the next start. */
  const [done, setDone] = useState(false);
  const overChats = resolvePresentation(session) === "main" && section === "chats";
  if (done || !overChats) return null;
  const otherSheet = links.sheet !== null || links.unlinked !== null;
  return <Question otherSheet={otherSheet} onDone={() => setDone(true)} />;
}

function Question({ otherSheet, onDone }: { otherSheet: boolean; onDone: () => void }) {
  const t = useT();
  const diagnostics = useDiagnostics();
  const { snapshot, error, available, reload, finishPrompt } = diagnostics;
  const pending = snapshot !== null && consentPending(snapshot.settings);
  const [shown, setShown] = useState(false);
  const [details, setDetails] = useState(false);
  const [finishing, setFinishing] = useState(false);
  // Once it is up it stays until it is answered, whatever opens later.
  if (pending && !otherSheet && !shown) setShown(true);

  // Answered already, on this device or another run: nothing to ask.
  useEffect(() => {
    if (snapshot !== null && !pending && !shown) onDone();
  }, [snapshot, pending, shown, onDone]);

  if (!shown) return null;

  /** Done, Close, Escape and a press outside all end here; it closes only once the answer is saved. */
  const finish = async () => {
    if (finishing || !available || error !== null) return;
    setFinishing(true);
    if (await finishPrompt()) onDone();
    else setFinishing(false);
  };

  // What is shared opens in the same sheet, with a way back to the question; Done is the question's alone.
  const back = () => setDetails(false);
  return (
    <Sheet
      title={t(details ? "systemSettings.whats-shared" : "systemSettings.help-improve")}
      onBack={details ? back : undefined}
      onClose={details ? back : () => void finish()}
      data-testid="diagnostics-prompt"
    >
      {details ? (
        <SharingDetails />
      ) : (
      <div className="system-page">
        <SharingChoices
          diagnostics={diagnostics}
          locked={finishing}
          summary={`${t("systemSettings.applies-to-all")} ${t("systemSettings.change-anytime")}`}
          onDetails={() => setDetails(true)}
        />
        {error !== null && (
          <RetryRow
            message={t(error === "load" ? "systemSettings.could-not-load-sharing" : "systemSettings.could-not-save-sharing")}
            label={t("systemSettings.retry")}
            onRetry={() => void reload()}
          />
        )}
        <div className="system-sheet">
          <Button
            loading={finishing}
            disabled={!available || error !== null}
            data-testid="diagnostics-done"
            onClick={() => void finish()}
          >
            {t("systemSettings.done")}
          </Button>
        </div>
      </div>
      )}
    </Sheet>
  );
}
