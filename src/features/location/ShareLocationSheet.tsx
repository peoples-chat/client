// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerShareSheets.swift (LocationPickerView: the
// position is found when it opens, shown, and sent only by "Send this location"; Cancel) and
// whitenoise-android/…/share/LocationPickerScreen.kt ("Share location"). Without a map (Brian, 2026-12-02): there is nothing
// to tap on, so the place is the device's own.
import { useEffect, useState } from "react";
import { useT } from "../../i18n";
import { Button, Icon, Sheet } from "../../ui";
import { coordinateLine, placeOf, type SharedLocation } from "./location";
import { currentPosition, type PositionResult } from "./position";

type Finding = { type: "finding" } | PositionResult;

export function ShareLocationSheet({
  locate = currentPosition,
  onSend,
  onClose,
}: {
  /** Where the device is; the web view's by default. */
  locate?: () => Promise<PositionResult>;
  /** False when it could not be sent; the sheet stays then. */
  onSend: (location: SharedLocation) => boolean;
  onClose: () => void;
}) {
  const t = useT();
  const [finding, setFinding] = useState<Finding>({ type: "finding" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setFinding({ type: "finding" });
    void locate().then((result) => {
      if (current) setFinding(result);
    });
    return () => {
      current = false;
    };
  }, [locate, attempt]);

  const found = finding.type === "found" ? finding.position : null;
  let status: string;
  if (finding.type === "finding") status = t("location.finding");
  else if (finding.type === "failed") status = t(finding.reason === "denied" ? "location.denied" : "location.unavailable");
  else status = "";

  return (
    <Sheet title={t("location.title")} onClose={onClose} data-testid="share-location">
      <div className="location-sheet">
        <span className="location-sheet-pin" aria-hidden="true">
          <Icon name="location" size={28} />
        </span>
        {found ? (
          <p className="location-sheet-coordinates" data-testid="share-location-coordinates">
            {coordinateLine(placeOf(found))}
          </p>
        ) : (
          <p className="location-sheet-status" role="status" data-testid="share-location-status" data-state={finding.type}>
            {status}
          </p>
        )}
        <div className="location-sheet-actions">
          {finding.type === "failed" ? (
            <Button emphasis="secondary" data-testid="share-location-retry" onClick={() => setAttempt((n) => n + 1)}>
              {t("location.try-again")}
            </Button>
          ) : (
            <Button
              icon="location"
              disabled={!found}
              loading={finding.type === "finding"}
              data-testid="share-location-send"
              onClick={() => {
                if (found && onSend({ latitude: found.latitude, longitude: found.longitude })) onClose();
              }}
            >
              {t("location.send")}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
