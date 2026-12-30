// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/SharedLocationPresentation.swift (SharedLocation.parse,
// SharedLocationText) and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/share/LocationShare.kt
// (formatCoordinate, the `Location: …maps?q=` form Android sends, isBareLocationShare)
// A shared location is a plain text message: a maps link with the coordinates. There is no event kind of its own.
import type { PhoneSystem } from "../../backend/backend";

export interface SharedLocation {
  latitude: number;
  longitude: number;
}

/** Longer texts are not read as a location (`SharedLocation.parse`). */
const maxLength = 2048;

/** Always a dot and six decimals: a locale's comma would break the link. */
export const coordinate = (value: number) => value.toFixed(6);

/** What is sent: White Noise iOS's link, nothing else in the message (`SharedLocationText.value`). */
export function locationText({ latitude, longitude }: SharedLocation): string {
  return `https://www.google.com/maps/search/?api=1&query=${coordinate(latitude)}%2C${coordinate(longitude)}`;
}

/** A place as a message names it: the coordinates with a dot and six decimals, as the core sends them. */
export interface Place {
  latitude: string;
  longitude: string;
}

export const placeOf = ({ latitude, longitude }: SharedLocation): Place => ({
  latitude: coordinate(latitude),
  longitude: coordinate(longitude),
});

/** "52.520008, 13.404954", as Android's card shows it. */
export const coordinateLine = ({ latitude, longitude }: Place) => `${latitude}, ${longitude}`;

function inRange(latitudeText: string, longitudeText: string): SharedLocation | null {
  // Number("") is 0, and Number accepts what Swift's Double() does not ("0x1", " 1"): only plain decimals.
  const decimal = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
  if (!decimal.test(latitudeText) || !decimal.test(longitudeText)) return null;
  const latitude = Number(latitudeText);
  const longitude = Number(longitudeText);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

/** `lat,lng`, exactly two parts. */
function pair(value: string): SharedLocation | null {
  const parts = value.split(",");
  return parts.length === 2 ? inRange(parts[0]!, parts[1]!) : null;
}

/** The one value of `name` in the query; a repeated or missing one is none. */
function unique(url: URL, name: string): string | null {
  const values = url.searchParams.getAll(name);
  return values.length === 1 ? values[0]! : null;
}

/** iOS's two forms: the whole text is a Google Maps search link with `api=1`, or an Apple Maps link with `ll`. */
function iosLocation(text: string): SharedLocation | null {
  if (!/^https:\/\//i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "" || url.port !== "") return null;
  switch (url.hostname.toLowerCase()) {
    case "www.google.com": {
      if (url.pathname !== "/maps/search/" && url.pathname !== "/maps/search") return null;
      if (unique(url, "api") !== "1") return null;
      const query = unique(url, "query");
      return query === null ? null : pair(query);
    }
    case "maps.apple.com": {
      if (url.pathname !== "/" && url.pathname !== "") return null;
      const ll = unique(url, "ll");
      return ll === null ? null : pair(ll);
    }
    default:
      return null;
  }
}

/** Android's form, when it is the whole message: `Location: https://maps.google.com/maps?q=lat,lng`. */
const androidForm =
  /^\s*(?:Location:\s*)?https:\/\/maps\.google\.com\/(?:maps)?\?q=(-?\d+(?:\.\d+)?)(?:,|%2C)(-?\d+(?:\.\d+)?)\s*$/i;

/**
 * The location a message is, or null when it is anything else. Only a message that is nothing but the link is one. The core
 * says it of a message (`content`); the chat list's line reads it here until it does there too.
 */
export function parseLocation(text: string): SharedLocation | null {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > maxLength) return null;
  const ios = iosLocation(trimmed);
  if (ios) return ios;
  const android = androidForm.exec(trimmed);
  return android ? inRange(android[1]!, android[2]!) : null;
}

/**
 * Where "Open in maps" goes (Brian, 2026-12-02): the phone's own maps app, Google Maps in the browser on a computer. iOS opens
 * Apple Maps links in Maps; Android hands `geo:` to the maps app the user chose.
 */
export function mapsUrl({ latitude, longitude }: Place, phone: PhoneSystem | null): string {
  const at = `${latitude},${longitude}`;
  if (phone === "ios") return `https://maps.apple.com/?ll=${at}&q=${at}`;
  if (phone === "android") return `geo:${at}?q=${at}`;
  return `https://www.google.com/maps/search/?api=1&query=${latitude}%2C${longitude}`;
}
