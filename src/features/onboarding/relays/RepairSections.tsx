// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayRepairSections.swift
// What saving would do to each entry of the published list.
import { useId } from "react";
import type { OnboardingRelayRepair, RelayRepairRow as RepairRow, RelayUse } from "../../../backend/backend";
import { type MessageKey, useT } from "../../../i18n";

const roleText: Record<RelayUse, MessageKey | null> = {
  readAndWrite: "onboarding.relay-read-write",
  read: "onboarding.relay-read",
  write: "onboarding.relay-write",
  inbox: null,
  other: null,
};

const restoresText: Record<RepairRow["restores"], MessageKey | null> = {
  none: null,
  read: "relaySetup.restores-read",
  write: "relaySetup.restores-write",
  readAndWrite: "relaySetup.restores-both",
  inbox: "relaySetup.restores-inbox",
};

const removalText: Record<RepairRow["removalReason"], MessageKey | null> = {
  none: null,
  retired: "relaySetup.removed-retired",
  authenticationRequired: "relaySetup.removed-authentication",
  paymentRequired: "relaySetup.removed-payment",
};

export function RepairSections({ repair, showsRoles }: { repair: OnboardingRelayRepair; showsRoles: boolean }) {
  const sections: [RepairRow["change"], MessageKey][] = repair.mode === "manualReview"
    ? [["kept", "relaySetup.current-relays"]]
    : [
        ["added", "relaySetup.will-be-added"],
        ["removed", "relaySetup.will-be-removed"],
        ["kept", "relaySetup.unchanged"],
      ];
  return sections.map(([change, title]) => (
    <Section key={change} title={title} rows={repair.rows.filter((row) => row.change === change)} showsRoles={showsRoles} />
  ));
}

function Section({ title, rows, showsRoles }: { title: MessageKey; rows: RepairRow[]; showsRoles: boolean }) {
  const t = useT();
  const id = useId();
  if (!rows.length) return null;
  return (
    <section className="setup-relays" aria-labelledby={id}>
      <h2 id={id}>{t(title)}</h2>
      <ul className="setup-list" data-testid={`repair-${rows[0]?.change}`}>
        {rows.map((row, index) => (
          // The rows of a section keep their order.
          <Row key={index} row={row} showsRoles={showsRoles} />
        ))}
      </ul>
    </section>
  );
}

const marks = { added: "+", removed: "−", kept: "=" };

function Row({ row, showsRoles }: { row: RepairRow; showsRoles: boolean }) {
  const t = useT();
  const notes = [showsRoles ? roleText[row.use] : null, restoresText[row.restores], removalText[row.removalReason]];
  const name = row.use === "other" ? t("relaySetup.other-entry") : (row.host ?? t("relaySetup.relay"));
  return (
    <li className={`repair-row repair-${row.change}`}>
      <span className="repair-mark" aria-hidden="true">
        {marks[row.change]}
      </span>
      <span className="repair-text">
        {/* The section's title says what is meant by the line through it. */}
        {row.change === "removed" ? <del>{name}</del> : <span>{name}</span>}
        {row.text && (
          <span className="ui-row-subtitle" dir="ltr">
            {row.text}
          </span>
        )}
        {row.invalid && <span className="relay-problem">{t("relaySetup.invalid-address")}</span>}
        {notes.map(
          (note) =>
            note && (
              <span key={note} className="ui-row-subtitle">
                {t(note)}
              </span>
            ),
        )}
      </span>
    </li>
  );
}
