// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/share/LocationBubble.kt
// (no map tiles: the pin, "Share location"'s card title, the coordinates and "Open in Maps", the whole card opening it) and
// whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (sharedLocationBody: the card in place of the link and its
// preview, labelled "Location")
// A shared location in a message. The design draws none; it is the quote card of m-chat with the attach sheet's pin.
import { openMaps } from "../../backend/external";
import { useT } from "../../i18n";
import { Icon, toasts } from "../../ui";
import { coordinateLine, mapsUrl, type SharedLocation } from "./location";
import "./location.css";
import type { PhoneSystem } from "../../backend/backend";

export function LocationCard({ location, phone }: { location: SharedLocation; phone: PhoneSystem | null }) {
  const t = useT();
  const open = async () => {
    if (!(await openMaps(mapsUrl(location, phone)))) toasts.error({ title: t("location.open-failed") });
  };
  const line = coordinateLine(location);
  return (
    <button
      type="button"
      className="location-card"
      aria-label={`${t("location.card")}: ${line}. ${t("location.open-in-maps")}`}
      data-testid="location-card"
      onClick={() => void open()}
    >
      <span className="location-pin" aria-hidden="true">
        <Icon name="location" size={22} />
      </span>
      <span className="location-text">
        <span className="location-title">{t("location.card")}</span>
        <span className="location-coordinates" data-testid="location-coordinates">
          {line}
        </span>
        <span className="location-open">
          {t("location.open-in-maps")}
          <Icon name="chevron-right" size={14} />
        </span>
      </span>
    </button>
  );
}
