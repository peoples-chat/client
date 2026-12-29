// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no radio. Design audit P22: boards 1.8.8 (m-notifications, "A contact comes within radio range / Only
// while the internet is down") and 1.8.9 (m-privacy, "Share my radio address / With direct contacts only").
// The two radio switches of the settings (#1046), each under a "Radio" heading: one on the Notifications page, one on the
// Privacy page. Both are the account's, kept by the back end in its radio store (core/crates/domain/src/api/radio.rs), and
// shown only where the device can pair a radio, as the Radio row of the settings is.
import { useState } from "react";
import { useActiveScopeId } from "../../app/context";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Icon, SectionHeading, SwitchRow } from "../../ui";
import { useRadio } from "./useRadio";
import "../settings/system/system.css";

type Which = "inRangeNotices" | "sharing";

function RadioSwitch({ which }: { which: Which }) {
  const t = useT();
  const { commands } = useBackend();
  const scopeId = useActiveScopeId();
  const { state } = useRadio();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (scopeId === null || state === null || !(state.canPair || state.radio)) return null;

  // What is shown is what the back end keeps: its `radio` change brings the new state.
  const change = async (on: boolean) => {
    setSaving(true);
    setFailed(false);
    try {
      await unwrap(
        which === "sharing" ? commands.setRadioSharing(scopeId, on) : commands.setRadioInRangeNotices(scopeId, on),
      );
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const sharing = which === "sharing";
  return (
    <>
      <SectionHeading>{t("radio.title")}</SectionHeading>
      <SwitchRow
        icon="radio"
        iconTone="radio"
        label={t(sharing ? "radio.share-address" : "radio.in-range-setting")}
        subtitle={t(sharing ? "radio.share-address-hint" : "radio.in-range-hint")}
        checked={state[which]}
        disabled={saving}
        data-testid={sharing ? "radio-sharing" : "radio-in-range"}
        onChange={(on) => void change(on)}
      />
      {failed && (
        <p className="system-error" role="alert" data-testid={sharing ? "radio-sharing-error" : "radio-in-range-error"}>
          <Icon name="info" size={16} />
          {t("radio.switch-failed")}
        </p>
      )}
    </>
  );
}

/** Notifications: "A contact comes within radio range", off until turned on. */
export function RadioInRangeSetting() {
  return <RadioSwitch which="inRangeNotices" />;
}

/** Privacy: "Share my radio address", on until turned off. */
export function RadioSharingSetting() {
  return <RadioSwitch which="sharing" />;
}
